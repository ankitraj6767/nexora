import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { deletePost, readDeletePost } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const postId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const pageId = '00000000-0000-4000-8000-000000000003';
const other = '00000000-0000-4000-8000-000000000004';
const own = {
  id: postId,
  authorId: userId,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
};
const page = { ...own, authorId: null, authorPage: { pageId } };
const prep = (post: unknown = own) =>
  vi.mocked(api).mockResolvedValueOnce({ userId, isSelf: true }).mockResolvedValueOnce(post);
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
beforeEach(() => vi.resetAllMocks());

it('deletes exact personal published post only after fresh own checks and exact 204', async () => {
  prep().mockResolvedValueOnce(undefined);
  expect(await deletePost({ postId })).toEqual({ deletedId: postId });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [`/api/v1/posts/${postId}`, read],
    [`/api/v1/posts/${postId}`, { method: 'DELETE', expectedStatus: 204 }],
  ]);
});
it('allows exact own page post but never treats another page as target', async () => {
  prep(page).mockResolvedValueOnce(undefined);
  expect(await deletePost({ postId, pageId })).toEqual({ deletedId: postId });
  prep(page);
  expect((await deletePost({ postId, pageId: other })).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([
  { ...own, isOwn: false },
  { ...own, id: other },
  { ...own, authorId: other },
  { ...own, state: 'SCHEDULED' },
  { ...own, pendingApproval: true },
  { ...own, archivedAt: '2026-01-01' },
  page,
  null,
])('rejects stale, wrong identity or non-published row %j', async (raw) => {
  prep(raw);
  expect((await deletePost({ postId })).error).toContain('No deletion was attempted');
  expect(api).toHaveBeenCalledTimes(2);
});
it('uncertain delete not replayed; 404 readback is unavailable rather than proof', async () => {
  prep().mockRejectedValueOnce(new ApiError(200, undefined, 'wrong receipt'));
  expect((await deletePost({ postId })).check).toBe(true);
  vi.mocked(api)
    .mockResolvedValueOnce({ userId, isSelf: true })
    .mockRejectedValueOnce(new ApiError(404, undefined, 'missing'));
  expect(await readDeletePost({ postId })).toBe('unavailable');
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'DELETE')).toHaveLength(1);
});
it('readback available is independent, no write', async () => {
  prep();
  expect(await readDeletePost({ postId })).toBe('available');
  expect(api).toHaveBeenCalledTimes(2);
});
