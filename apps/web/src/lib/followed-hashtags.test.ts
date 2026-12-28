import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  currentFollowedTag,
  exactFollowedTagPage,
  readFollowedHashtags,
} from './followed-hashtags';
import { followedTagHref, ownTagCursor, FOLLOWED_TAGS_HREF } from './followed-tag-navigation';
import { tagReadScope } from './tag-page';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  now = '2026-12-28T00:00:00.123456Z',
  tag = 'fixturetag',
  cursor = 'native_opaque';
const rows = [
  { tag, followedAt: now },
  { tag: 'oldertag', followedAt: '2026-12-27T00:00:00Z' },
];
const page = { items: rows, nextCursor: 'newest_opaque', totalCount: null };
beforeEach(() => vi.resetAllMocks());
it('opaque own position permits legitimate longer Unicode-issued token without interpretation', () => {
  const long = 'A_'.repeat(400);
  expect(ownTagCursor(long)).toBe(long);
  expect(followedTagHref(long)).toBe(FOLLOWED_TAGS_HREF + '?cursor=' + long);
  expect(ownTagCursor('bad=')).toBeUndefined();
  expect(ownTagCursor(['one', 'two'])).toBeUndefined();
  expect(ownTagCursor('a'.repeat(1025))).toBeUndefined();
});
it('preserve exact native own order/timestamps and empty continuation, not an inferred all-history count', () => {
  expect(exactFollowedTagPage(page)).toEqual({ items: rows, nextCursor: page.nextCursor });
  expect(exactFollowedTagPage({ ...page, items: [] })).toEqual({
    items: [],
    nextCursor: page.nextCursor,
  });
  expect(exactFollowedTagPage({ ...page, nextCursor: null })).toEqual({
    items: rows,
    nextCursor: null,
  });
  expect(exactFollowedTagPage(page, page.nextCursor)).toBeNull();
});
it.each([
  null,
  { items: [] },
  { ...page, totalCount: 2 },
  { ...page, nextCursor: 'bad=' },
  { ...page, items: [rows[0], rows[0]] },
  { ...page, items: [{ tag: 'BadTag', followedAt: now }] },
  { ...page, items: [{ tag, followedAt: 'bad' }] },
])('malformed own page is unavailable, not empty %j', (value) =>
  expect(exactFollowedTagPage(value)).toBeNull(),
);
it('exact current own native page with opaque position, no public tag summary fanout', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(page);
  expect(await readFollowedHashtags(viewer, cursor)).toEqual({
    kind: 'ready',
    viewerId: viewer,
    cursor,
    page: { items: rows, nextCursor: page.nextCursor },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', tagReadScope);
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/users/me/hashtags?limit=20&cursor=' + cursor,
    tagReadScope,
  );
  expect(api).toHaveBeenCalledTimes(2);
});
it('invalid or retired owner no private list reads; no silent first page', async () => {
  expect(await readFollowedHashtags(undefined, undefined)).toEqual({ kind: 'unavailable' });
  expect(await readFollowedHashtags(viewer, 'bad=')).toEqual({ kind: 'invalid-cursor' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await readFollowedHashtags(viewer, undefined)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', tagReadScope);
});
it('native invalid cursor directly returns explicit first review and service outage not fake empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Expired' } }, 'Expired'),
    );
  expect(await readFollowedHashtags(viewer, cursor)).toEqual({ kind: 'invalid-cursor' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'));
  expect(await readFollowedHashtags(viewer, cursor)).toEqual({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('selected owning row must still have exact persisted incarnation in originating current page', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(page);
  expect(await currentFollowedTag({ viewerId: viewer, tag, followedAt: now, cursor })).toBe(true);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(page);
  expect(
    await currentFollowedTag({ viewerId: viewer, tag, followedAt: '2026-12-28T00:00:00Z', cursor }),
  ).toBe(false);
  expect(api).toHaveBeenCalledTimes(2);
});
