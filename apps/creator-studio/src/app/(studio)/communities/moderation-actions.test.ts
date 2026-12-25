import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  approveJoinRequest,
  denyJoinRequest,
  approvePendingPost,
  rejectPendingPost,
} from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const community = '00000000-0000-4000-8000-000000000001';
const item = '00000000-0000-4000-8000-000000000002';
beforeEach(() => vi.resetAllMocks());
it('all four moderation operations require exact documented 204', async () => {
  vi.mocked(api).mockResolvedValue(undefined);
  expect(await approveJoinRequest(community, item)).toEqual({
    success: 'Approved. They are now a member.',
  });
  expect(await denyJoinRequest(community, item, ' note ')).toEqual({
    success: 'Denied. The applicant is not notified.',
  });
  expect(await approvePendingPost(community, item)).toEqual({
    success: 'Published to the community.',
  });
  expect(await rejectPendingPost(community, item)).toEqual({
    success: 'Rejected. The author is not notified; it leaves their pending list.',
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    [
      `/api/v1/communities/${community}/join-requests/${item}/approve`,
      { method: 'POST', expectedStatus: 204 },
    ],
    [
      `/api/v1/communities/${community}/join-requests/${item}/deny`,
      { method: 'POST', body: { reason: 'note' }, expectedStatus: 204 },
    ],
    [
      `/api/v1/posts/community/${community}/pending/${item}/approve`,
      { method: 'POST', expectedStatus: 204 },
    ],
    [
      `/api/v1/posts/community/${community}/pending/${item}/reject`,
      { method: 'POST', expectedStatus: 204 },
    ],
  ]);
});
it.each([
  new ApiError(200, undefined, 'wrong success'),
  new ApiError(502, undefined, 'gateway'),
  new ApiError(404, undefined, 'stale'),
  new ApiError(409, undefined, 'conflict'),
  new Error('transport'),
])('never claims decision or retries on unconfirmed response %s', async (error) => {
  vi.mocked(api).mockRejectedValue(error);
  const state = await approveJoinRequest(community, item);
  expect(state.check).toBe(true);
  expect(state.success).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(1);
});
it('invalid target and oversized private note are refused without mutation', async () => {
  expect(await denyJoinRequest(community, item, 'x'.repeat(501))).toHaveProperty('error');
  expect(await approvePendingPost('bad', item)).toHaveProperty('error');
  expect(await rejectPendingPost(community, 'bad')).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
});
