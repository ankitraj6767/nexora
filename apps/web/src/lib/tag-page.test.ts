import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  exactTagSummary,
  exactTagTimeline,
  exactRelatedTags,
  exactTagTrend,
  readTagPage,
  routeTag,
  tagReadScope,
} from './tag-page';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  postId = '33333333-3333-4333-8333-333333333333',
  tag = 'fixturetag',
  now = '2026-12-28T00:00:00Z';
const summary = { tag, following: false, postCount: 7 };
const post = {
  id: postId,
  authorId: other,
  kind: 'TEXT',
  body: '#' + tag,
  createdAt: now,
  audience: 'PUBLIC',
  state: 'PUBLISHED',
  pendingApproval: false,
  replySettings: 'EVERYONE',
  allowReshare: true,
  entities: [{ kind: 'HASHTAG', hashtag: tag, start: 0, end: tag.length + 1, resolved: true }],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  canReply: true,
  isOwn: false,
};
const page = { items: [post], nextCursor: 'opaque_cursor_1', totalCount: null };
const trend = { terms: [{ term: tag, volume: 27, computedAt: now }], computedAt: now };
const related = {
  results: [
    { type: 'HASHTAG', id: 'fixture-1', title: tag + 'related' },
    { type: 'USER', id: 'other', title: 'notatag' },
    { type: 'HASHTAG', id: 'fixture-2', title: tag + 'related' },
    { type: 'HASHTAG', id: 'fixture-self', title: tag },
  ],
  hasMore: false,
  degraded: false,
};
beforeEach(() => vi.resetAllMocks());
function actor() {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer });
}
it('uses native multilingual grammar and malformed percent paths never throw', () => {
  expect(routeTag('FiXtUrEtAg')).toBe(tag);
  expect(routeTag(encodeURIComponent('नमस्ते'))).toBe('नमस्ते');
  expect(routeTag('%ZZ')).toBeNull();
  expect(routeTag('2026')).toBeNull();
  expect(routeTag(encodeURIComponent('नमस्ते_२०२६'))).toBe('नमस्ते_२०२६');
  expect(routeTag(encodeURIComponent('a_\u093e'))).toBeNull();
});
it('exact signed summary requires current tag, boolean owner state and safe lifetime aggregate', () => {
  expect(exactTagSummary(summary, tag)).toEqual(summary);
  for (const value of [
    { ...summary, tag: 'different' },
    { ...summary, following: undefined },
    { ...summary, postCount: -1 },
  ]) {
    expect(exactTagSummary(value, tag)).toBeNull();
  }
});
it('exact selected tag association and current visible rows, opaque continuation retained including empty', () => {
  expect(exactTagTimeline(page, tag, undefined, viewer)).toEqual({
    items: [post],
    nextCursor: page.nextCursor,
  });
  expect(exactTagTimeline({ ...page, items: [] }, tag, undefined, viewer)).toEqual({
    items: [],
    nextCursor: page.nextCursor,
  });
  expect(exactTagTimeline({ ...page, nextCursor: null }, tag, undefined, viewer)).toEqual({
    items: [post],
    nextCursor: null,
  });
});
it.each([
  null,
  { items: [] },
  { ...page, totalCount: 1 },
  { ...page, nextCursor: 'bad=' },
  { ...page, items: [post, post] },
  { ...page, items: [{ ...post, entities: [...post.entities, null] }] },
  { ...page, items: [{ ...post, entities: [{ kind: 'HASHTAG', hashtag: 'other' }] }] },
  { ...page, items: [{ ...post, state: 'SCHEDULED' }] },
  { ...page, items: [{ ...post, isOwn: true }] },
])('wrong or malformed page never renders arbitrary rows %j', (value) =>
  expect(exactTagTimeline(value, tag, undefined, viewer)).toBeNull(),
);
it('next cursor must not repeat current, exact native timestamps and related type/deduplication', () => {
  expect(exactTagTimeline(page, tag, page.nextCursor, viewer)).toBeNull();
  expect(exactTagTrend(trend, tag)).toBe(27);
  expect(exactTagTrend({ ...trend, computedAt: 'bad' }, tag)).toBeNull();
  expect(exactTagTrend({ ...trend, terms: [...trend.terms, ...trend.terms] }, tag)).toBeNull();
  expect(exactRelatedTags(related, tag)).toEqual([tag + 'related']);
});
it('known current owner, exact summary, exact native scoped page, optional native context only', async () => {
  actor();
  vi.mocked(api)
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(trend)
    .mockResolvedValueOnce(related);
  expect(await readTagPage(viewer, tag, undefined)).toMatchObject({
    kind: 'ready',
    viewerId: viewer,
    summary,
    timeline: { items: [post], nextCursor: page.nextCursor },
    trending: 27,
    related: [tag + 'related'],
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', tagReadScope);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/hashtags/${tag}`, tagReadScope);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/hashtags/${tag}/posts?limit=20`, tagReadScope);
  expect(api).toHaveBeenCalledTimes(5);
});
it('explicit opaque continuation only, short/empty continues, no context refetch', async () => {
  actor();
  vi.mocked(api)
    .mockResolvedValueOnce(summary)
    .mockResolvedValueOnce({ ...page, items: [] });
  expect(await readTagPage(viewer, tag, 'older_cursor')).toMatchObject({
    kind: 'ready',
    cursor: 'older_cursor',
    timeline: { items: [], nextCursor: page.nextCursor },
    trending: null,
    related: [],
  });
  expect(api).toHaveBeenNthCalledWith(
    3,
    `/api/v1/hashtags/${tag}/posts?limit=20&cursor=older_cursor`,
    tagReadScope,
  );
  expect(api).toHaveBeenCalledTimes(3);
});
it.each(['', 'bad=', ['one', 'two']])(
  'invalid local cursor is explicit first review, never broad anonymous or first page read %j',
  async (cursor) => {
    expect(await readTagPage(viewer, tag, cursor)).toEqual({
      kind: 'invalid-cursor',
      reviewHref: '/tags/' + tag,
    });
    expect(api).not.toHaveBeenCalled();
  },
);
it('current owner unavailable or another actor does not read anonymous-capable tag endpoints', async () => {
  expect(await readTagPage(undefined, tag, undefined)).toMatchObject({ kind: 'unavailable' });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await readTagPage(viewer, tag, undefined)).toMatchObject({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', tagReadScope);
});
it('denied header stops before timeline/context, wrong owner-like summary is unavailable', async () => {
  actor();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'Unavailable'));
  expect(await readTagPage(viewer, tag, undefined)).toMatchObject({ kind: 'denied' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  actor();
  vi.mocked(api).mockResolvedValueOnce({ ...summary, following: undefined });
  expect(await readTagPage(viewer, tag, undefined)).toMatchObject({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(2);
});
it('native invalid cursor no first-page fallback; unavailable not fake empty', async () => {
  actor();
  vi.mocked(api)
    .mockResolvedValueOnce(summary)
    .mockRejectedValueOnce(
      new ApiError(400, { error: { code: 'INVALID_CURSOR', message: 'Expired' } }, 'Expired'),
    );
  expect(await readTagPage(viewer, tag, 'opaque_cursor')).toEqual({
    kind: 'invalid-cursor',
    reviewHref: '/tags/' + tag,
  });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  actor();
  vi.mocked(api)
    .mockResolvedValueOnce(summary)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'));
  expect(await readTagPage(viewer, tag, undefined)).toMatchObject({ kind: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(3);
});
