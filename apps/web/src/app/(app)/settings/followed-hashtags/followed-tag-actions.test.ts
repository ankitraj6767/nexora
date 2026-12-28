import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { tagReadScope } from '@/lib/tag-page';
import { openFollowedTag, unfollowOwnTag } from './followed-tag-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewerId = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  tag = 'fixturetag',
  followedAt = '2026-12-28T00:00:00.123456Z',
  cursor = 'native_opaque';
const selection = { viewerId, tag, followedAt, cursor },
  page = { items: [{ tag, followedAt }], nextCursor: null, totalCount: null };
beforeEach(() => vi.resetAllMocks());
function proof() {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId }).mockResolvedValueOnce(page);
}
it('selected native current own row can unfollow without any public summary gate, even historical blocked tag', async () => {
  proof();
  vi.mocked(api)
    .mockResolvedValueOnce({ tag, following: false })
    .mockResolvedValueOnce({ userId: viewerId });
  expect(await unfollowOwnTag(selection)).toEqual({ kind: 'confirmed', tag });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', tagReadScope);
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/users/me/hashtags?limit=20&cursor=' + cursor,
    tagReadScope,
  );
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/hashtags/${tag}/follow`, {
    ...tagReadScope,
    method: 'DELETE',
  });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/users/me', tagReadScope);
  expect(api).toHaveBeenCalledTimes(4);
});
it('open selected tag only exact native current summary following true and same current actor; no write', async () => {
  proof();
  vi.mocked(api)
    .mockResolvedValueOnce({ tag, following: true, postCount: 0 })
    .mockResolvedValueOnce({ userId: viewerId });
  expect(await openFollowedTag(selection)).toEqual({ kind: 'open', tag });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/hashtags/${tag}`, tagReadScope);
  expect(api).toHaveBeenCalledTimes(4);
});
it('public unavailable tag yields no link or mutation, leaves own deletion independent', async () => {
  proof();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'Unavailable'));
  expect(await openFollowedTag(selection)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(3);
});
it.each([
  { tag, following: false, postCount: 1 },
  { tag: 'different', following: true, postCount: 0 },
  { tag, postCount: 0 },
])('unconfirmed current summary never permits open %j', async (summary) => {
  proof();
  vi.mocked(api).mockResolvedValueOnce(summary);
  expect(await openFollowedTag(selection)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('selected row is stale, wrong owner or changed incarnation never writes/opens', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockResolvedValueOnce({ ...page, items: [{ tag, followedAt: '2026-12-28T00:00:01Z' }] });
  expect(await unfollowOwnTag(selection)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await openFollowedTag(selection)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(1);
});
it('invalid originating position refuses rather than broader first-page proof', async () => {
  expect(await unfollowOwnTag({ ...selection, cursor: 'bad=' })).toEqual({ kind: 'review' });
  expect(api).not.toHaveBeenCalled();
});
it.each([null, {}, { tag, following: true }, { tag: 'different', following: false }])(
  'wrong desired/native row mutation receipt is review only %j',
  async (receipt) => {
    proof();
    vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await unfollowOwnTag(selection)).toEqual({ kind: 'review' });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it.each([
  new Error('Lost'),
  new ApiError(204, undefined, 'Wrong status'),
  new ApiError(403, undefined, 'Denied'),
])('unknown and denied cannot replay %j', async (error) => {
  proof();
  vi.mocked(api).mockRejectedValueOnce(error);
  expect(await unfollowOwnTag(selection)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('retired viewer after native receipt receives no old tag confirmation', async () => {
  proof();
  vi.mocked(api)
    .mockResolvedValueOnce({ tag, following: false })
    .mockResolvedValueOnce({ userId: other });
  expect(await unfollowOwnTag(selection)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(4);
});
