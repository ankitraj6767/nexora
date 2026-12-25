import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  approveComment,
  deleteComment,
  hideComment,
  setCommentPinned,
  restrictAccount,
  unrestrictAccount,
} from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const commentId = '00000000-0000-4000-8000-000000000001';
const postId = '00000000-0000-4000-8000-000000000002';
const userId = '00000000-0000-4000-8000-000000000003';
const receipt = { id: commentId, postId, state: 'PUBLISHED', canModerate: true, pinned: true };
function form(overrides: Record<string, string> = {}) {
  const data = new FormData();
  for (const [k, v] of Object.entries({ commentId, postId, userId, pinned: 'true', ...overrides }))
    data.set(k, v);
  return data;
}
beforeEach(() => vi.resetAllMocks());
it('approves only exact published comment under the intended post and moderator receipt', async () => {
  vi.mocked(api).mockResolvedValue(receipt);
  expect(await approveComment({}, form())).toEqual({ done: 'Approved' });
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/comments/${commentId}/approve`, {
    method: 'POST',
    expectedStatus: 200,
  });
});
it.each([
  { ...receipt, id: userId },
  { ...receipt, postId: userId },
  { ...receipt, state: 'HELD' },
  { ...receipt, canModerate: false },
  null,
])('rejects inaccurate approve receipt %j', async (raw) => {
  vi.mocked(api).mockResolvedValue(raw);
  expect((await approveComment({}, form())).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
});
it('checks exact pin direction and disallows crafted malformed direction', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(receipt)
    .mockResolvedValueOnce({ ...receipt, pinned: true })
    .mockResolvedValueOnce({ ...receipt, pinned: false });
  expect(await setCommentPinned({}, form())).toEqual({ done: 'Pinned' });
  expect((await setCommentPinned({}, form({ pinned: 'false' }))).check).toBe(true);
  expect(await setCommentPinned({}, form({ pinned: 'false' }))).toEqual({ done: 'Unpinned' });
  expect(await setCommentPinned({}, form({ pinned: 'bad' }))).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(3);
});
it('requires exact 204 for hide/delete/restriction changes', async () => {
  vi.mocked(api).mockResolvedValue(undefined);
  expect(await hideComment({}, form())).toEqual({ done: 'Hidden' });
  expect(await deleteComment({}, form())).toEqual({ done: 'Deleted' });
  expect(await restrictAccount({}, form())).toEqual({ done: 'Restricted' });
  expect(await unrestrictAccount({}, form())).toEqual({ done: 'Restriction removed' });
  expect(vi.mocked(api).mock.calls).toEqual([
    [`/api/v1/comments/${commentId}/hide`, { method: 'POST', expectedStatus: 204 }],
    [`/api/v1/comments/${commentId}`, { method: 'DELETE', expectedStatus: 204 }],
    [`/api/v1/graph/restrictions/${userId}`, { method: 'POST', expectedStatus: 204 }],
    [`/api/v1/graph/restrictions/${userId}`, { method: 'DELETE', expectedStatus: 204 }],
  ]);
});
it.each([
  new ApiError(200, undefined, 'wrong success'),
  new ApiError(404, undefined, 'unavailable'),
  new ApiError(503, undefined, 'outage'),
  new Error('transport'),
])('uncertain delete never claims success or retries %s', async (err) => {
  vi.mocked(api).mockRejectedValue(err);
  const result = await deleteComment({}, form());
  expect(result.check).toBe(true);
  expect(result.done).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
