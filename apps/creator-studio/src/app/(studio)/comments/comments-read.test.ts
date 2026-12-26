import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedHeldComments,
  checkedRestrictions,
  readComments,
  restrictionBoundary,
  commentsHref,
} from './comments-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001';
const author = '00000000-0000-4000-8000-000000000002';
const id = '00000000-0000-4000-8000-000000000003';
const post = '00000000-0000-4000-8000-000000000004';
const other = '00000000-0000-4000-8000-000000000005';
const date = '2026-12-26T00:00:00.123456Z';
const held = {
  commentId: id,
  postId: post,
  authorId: author,
  authorHandle: 'fixture',
  depth: 0,
  body: 'Synthetic held',
  heldReason: 'RESTRICTED',
  createdAt: date,
};
const restricted = { userId: author, handle: 'fixture', since: date };
const settings = { whoCanComment: 'EVERYONE', holdForReviewFrom: 'NO_ONE', blockedKeywords: [] };
const me = { userId: actor, isSelf: true },
  read = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('actual native actor then independently exact held/settings/restrictions, no fabricated owner or state field', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ items: [held], nextCursor: 'next_cursor' })
    .mockResolvedValueOnce(settings)
    .mockResolvedValueOnce([restricted]);
  expect(await readComments('current_cursor', undefined, undefined)).toEqual({
    held: { status: 'ready', value: { items: [held], nextCursor: 'next_cursor' } },
    controls: { status: 'ready', value: settings },
    restricted: { status: 'ready', value: [restricted] },
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', read);
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/creators/me/comments/held?limit=20&cursor=current_cursor',
    read,
  );
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/comments/controls', read);
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/graph/restrictions?limit=50', read);
});
it.each([
  { ...held, commentId: 'bad' },
  { ...held, postId: 'bad' },
  { ...held, authorId: 'bad' },
  { ...held, depth: 4 },
  { ...held, depth: 0, parentCommentId: other },
  { ...held, depth: 1 },
  { ...held, depth: 1, parentCommentId: id },
  { ...held, heldReason: 'UNKNOWN' },
  { ...held, createdAt: '2026-02-30T00:00:00Z' },
  { ...held, editedAt: '2026-12-25T00:00:00Z' },
  { ...held, body: null },
])('malformed held row cannot render moderation controls %j', (raw) =>
  expect(checkedHeldComments({ items: [raw] })).toBeNull(),
);
it('visible parent same post/depth and chronological precise order, missing parent allowed across pages', () => {
  const child = {
    ...held,
    commentId: other,
    depth: 1,
    parentCommentId: id,
    createdAt: '2026-12-26T00:00:00.123457Z',
  };
  expect(checkedHeldComments({ items: [held, child] })?.items).toHaveLength(2);
  expect(checkedHeldComments({ items: [child] })?.items).toHaveLength(1);
  expect(checkedHeldComments({ items: [held, { ...child, postId: other }] })).toBeNull();
  expect(checkedHeldComments({ items: [held, { ...child, depth: 2 }] })).toBeNull();
  expect(checkedHeldComments({ items: [child, held] })).toBeNull();
  expect(checkedHeldComments({ items: [held, held] })).toBeNull();
});
it('actual omitted names valid for withheld restriction, exact newest keyset and no self/duplicate', () => {
  const row = { userId: other, since: date, handle: null, displayName: null };
  expect(checkedRestrictions([row, restricted], actor, null)).toEqual([
    { userId: other, since: date },
    restricted,
  ]);
  expect(checkedRestrictions([restricted, row], actor, null)).toBeNull();
  expect(checkedRestrictions([restricted, restricted], actor, null)).toBeNull();
  expect(checkedRestrictions([{ ...restricted, userId: actor }], actor, null)).toBeNull();
  expect(checkedRestrictions([{ ...restricted, since: null }], actor, null)).toBeNull();
  expect(checkedRestrictions([restricted], actor, { since: date, userId: other })).toEqual([
    restricted,
  ]);
  expect(checkedRestrictions([row], actor, { since: date, userId: other })).toBeNull();
});
it('exact restriction keyset uses both native fields, held cursor retained in href', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(settings)
    .mockResolvedValueOnce([restricted]);
  expect((await readComments(undefined, date, other)).restricted).toEqual({
    status: 'ready',
    value: [restricted],
  });
  expect(api).toHaveBeenNthCalledWith(
    4,
    '/api/v1/graph/restrictions?limit=50&before=' + encodeURIComponent(date) + '&beforeId=' + other,
    read,
  );
  expect(commentsHref('opaque_cursor', restrictionBoundary(date, other))).toBe(
    '/comments?cursor=opaque_cursor&before=' + encodeURIComponent(date) + '&beforeId=' + other,
  );
  expect(restrictionBoundary(date, undefined)).toBeNull();
});
it('invalid held or restriction cursor skips only that read; exact settings still ready', async () => {
  vi.mocked(api).mockResolvedValueOnce(me).mockResolvedValueOnce(settings);
  const result = await readComments('bad/path', date, undefined);
  expect(result).toEqual({
    held: { status: 'unavailable' },
    controls: { status: 'ready', value: settings },
    restricted: { status: 'unavailable' },
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('repeated/expired held cursor, native denied settings and malformed restricted independent', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ items: [], nextCursor: 'same_cursor' })
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    )
    .mockResolvedValueOnce([{}]);
  expect(await readComments('same_cursor', undefined, undefined)).toEqual({
    held: { status: 'unavailable' },
    controls: { status: 'denied' },
    restricted: { status: 'unavailable' },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Stale' } }, ''),
    )
    .mockResolvedValueOnce(settings)
    .mockResolvedValueOnce([]);
  expect((await readComments('stale_cursor', undefined, undefined)).held).toEqual({
    status: 'unavailable',
  });
});
it('true/filtered empty and corrupt settings are distinct; unconfirmed actor makes no private reads', async () => {
  expect(checkedHeldComments({ items: [], nextCursor: 'next_cursor' })).toEqual({
    items: [],
    nextCursor: 'next_cursor',
  });
  expect(checkedHeldComments({ items: [], nextCursor: 'bad/path' })).toBeNull();
  vi.mocked(api).mockResolvedValueOnce({ userId: actor, isSelf: false });
  expect(await readComments(undefined, undefined, undefined)).toEqual({
    held: { status: 'unavailable' },
    controls: { status: 'unavailable' },
    restricted: { status: 'unavailable' },
  });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce({ ...settings, blockedKeywords: ['UPPER'] })
    .mockResolvedValueOnce([]);
  expect((await readComments(undefined, undefined, undefined)).controls).toEqual({
    status: 'unavailable',
  });
});
it('global held GIF-only projection safely carries authorized animation and explicit missing original', () => {
  const media = {
    id: other,
    kind: 'GIF',
    status: 'READY',
    contentType: 'image/gif',
    renditions: [
      {
        variant: 'ORIGINAL',
        contentType: 'image/gif',
        url: 'https://media.example.test/comment.gif?sig=fixture',
        expiresAt: '2099-01-01T00:00:00Z',
      },
    ],
  };
  expect(
    checkedHeldComments({ items: [{ ...held, body: '', gif: media }] })?.items[0]?.gifPreview,
  ).toMatchObject({
    status: 'available',
    url: media.renditions[0]?.url,
  });
  expect(
    checkedHeldComments({ items: [{ ...held, body: '', gifUnavailable: true }] })?.items[0]
      ?.gifPreview,
  ).toEqual({ status: 'unavailable' });
  expect(
    checkedHeldComments({ items: [{ ...held, body: '', gif: { ...media, kind: 'IMAGE' } }] })
      ?.items[0]?.gifPreview,
  ).toEqual({ status: 'unavailable' });
});
