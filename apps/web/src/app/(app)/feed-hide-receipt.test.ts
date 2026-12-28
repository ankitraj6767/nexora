import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { hidePostFromFeed } from './actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/post-fanout', () => ({ observePostFanout: vi.fn() }));
const viewer = '11111111-1111-4111-8111-111111111111',
  postId = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const scope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
const changed = { ok: false, code: 'FEED_HIDE_SCOPE_CHANGED' };
const unknown = { ok: false, code: 'FEED_HIDE_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());
function preflight() {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ id: postId, isOwn: false });
}
it('exact existing native204 current actor/post, no Flight invalidation', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ userId: viewer });
  expect(await hidePostFromFeed(postId, viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', scope);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${postId}`, scope);
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/feed/signals/HIDE_POST', {
    ...scope,
    expectedStatus: 204,
    method: 'POST',
    body: { postId, feedKind: 'HOME' },
  });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/users/me', scope);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('stale actor refuses before reading post or writing', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await hidePostFromFeed(postId, viewer)).toEqual(changed);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', scope);
});
it.each([null, { id: other, isOwn: false }, { id: postId, isOwn: true }, { id: postId }])(
  'wrong or own current post refuses %j',
  async (post) => {
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(post);
    expect(await hidePostFromFeed(postId, viewer)).toEqual(changed);
    expect(api).toHaveBeenCalledTimes(2);
  },
);
it('invalid selected id or viewer sends nothing', async () => {
  expect(await hidePostFromFeed('bad', viewer)).toEqual(changed);
  expect(await hidePostFromFeed(postId, 'bad')).toEqual(changed);
  expect(api).not.toHaveBeenCalled();
});
it.each([null, {}, true])('nonempty malformed receipt never dismisses %j', async (value) => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(value);
  expect(await hidePostFromFeed(postId, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  new ApiError(200, undefined, 'Wrong status'),
  new ApiError(404, undefined, 'Unavailable'),
  new Error('Lost'),
])('unconfirmed/denied transport no replay %j', async (error) => {
  preflight();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await hidePostFromFeed(postId, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('actor retirement after native mutation cannot dismiss another owner card', async () => {
  preflight();
  vi.mocked(api).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ userId: other });
  expect(await hidePostFromFeed(postId, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
});
