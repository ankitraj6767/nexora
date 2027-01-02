import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedPublishedPage, readOwnPublished } from './published-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  a = '00000000-0000-4000-8000-000000000002',
  b = '00000000-0000-4000-8000-000000000003',
  c = '00000000-0000-4000-8000-000000000004',
  pageId = '00000000-0000-4000-8000-000000000005',
  other = '00000000-0000-4000-8000-000000000006';
const time = '2027-01-03T00:30:00.123456Z';
const post = {
  id: c,
  authorId: owner,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  kind: 'TEXT',
  body: 'Own post',
  audience: 'PRIVATE',
  reactionCount: 2,
  commentCount: 0,
  shareCount: 1,
  createdAt: time,
  editedAt: null,
  scheduledFor: null,
  archivedAt: null,
  media: [
    {
      id: other,
      kind: 'IMAGE',
      status: 'READY',
      renditions: [{ url: 'https://example.test/withheld' }],
    },
  ],
  replySettings: 'NO_ONE',
  allowReshare: false,
};
const byline = { pageId, slug: 'synthetic-page', name: 'Synthetic Page', verified: false };
const pagePost = {
  ...post,
  id: b,
  authorId: null,
  authorHandle: null,
  authorDisplayName: null,
  authorPage: byline,
  body: 'Page post',
  audience: 'PUBLIC',
};
const withheld = {
  ...post,
  id: a,
  authorId: null,
  authorHandle: null,
  authorDisplayName: null,
  authorPage: null,
  body: 'Byline not currently available',
};
const envelope = {
  items: [post, pagePost, withheld],
  nextCursor: 'opaque_next',
  totalCount: null,
  empty: false,
};
const end = { items: [], nextCursor: null, totalCount: null, empty: true };
const me = { userId: owner, isSelf: true },
  options = { expectedStatus: 200, cache: 'no-store' };
beforeEach(() => vi.resetAllMocks());
it('native sparse page includes exact personal, Page and unavailable-Page attribution, no hidden operator or signed media', () => {
  const projected = checkedPublishedPage(envelope, owner);
  expect(projected?.nextCursor).toBe('opaque_next');
  expect(
    projected?.items.map((p) => ({
      id: p.id,
      authorPage: p.authorPage,
      pageUnavailable: p.pageUnavailable,
      body: p.body,
    })),
  ).toEqual([
    { id: c, authorPage: undefined, pageUnavailable: false, body: 'Own post' },
    {
      id: b,
      authorPage: { pageId, slug: byline.slug, name: byline.name },
      pageUnavailable: false,
      body: 'Page post',
    },
    { id: a, authorPage: undefined, pageUnavailable: true, body: 'Byline not currently available' },
  ]);
  expect(JSON.stringify(projected)).not.toContain('https://example.test/withheld');
  expect(JSON.stringify(projected)).not.toContain(owner);
  expect(checkedPublishedPage(end, owner)).toEqual({ items: [], nextCursor: null });
});
it('valid native Java trim-only visually blank Page name retained and byline raw slug exact', () => {
  const projected = checkedPublishedPage(
    { ...envelope, items: [{ ...pagePost, authorPage: { ...byline, name: '\u2000\u3000' } }] },
    owner,
  );
  expect(projected?.items[0]?.authorPage).toEqual({
    pageId,
    slug: byline.slug,
    name: '\u2000\u3000',
  });
});
it.each([
  null,
  { ...envelope, items: [post, post] },
  { ...envelope, items: [withheld, pagePost] },
  { ...envelope, items: [{ ...post, isOwn: false }] },
  { ...envelope, items: [{ ...post, authorId: other }] },
  { ...envelope, items: [{ ...pagePost, authorId: owner }] },
  { ...envelope, items: [{ ...pagePost, authorHandle: 'unexpected' }] },
  { ...envelope, items: [{ ...withheld, authorDisplayName: 'unexpected' }] },
  { ...envelope, items: [{ ...pagePost, authorPage: { ...byline, slug: 'bad slug' } }] },
  { ...envelope, items: [{ ...pagePost, authorPage: { ...byline, name: ' ' } }] },
  { ...envelope, items: [{ ...post, state: 'PENDING_APPROVAL' }] },
  { ...envelope, items: [{ ...post, pendingApproval: true }] },
  { ...envelope, items: [{ ...post, archivedAt: time }] },
  { ...envelope, items: [{ ...post, scheduledFor: time }] },
  { ...envelope, items: [{ ...post, createdAt: '2027-02-30T00:30:00Z' }] },
  { ...envelope, items: [{ ...post, editedAt: '2027-01-01T00:00:00Z' }] },
  { ...envelope, items: [{ ...post, audience: 'UNKNOWN' }] },
  { ...envelope, items: [{ ...post, reactionCount: -1 }] },
  { ...envelope, items: [{ ...post, commentCount: 2147483648 }] },
  { ...envelope, items: Array.from({ length: 21 }, () => post) },
  { ...envelope, totalCount: 0 },
  { ...envelope, empty: true },
  { ...envelope, nextCursor: 'bad cursor' },
  { ...end, nextCursor: 'opaque_next' },
])('malformed receipt unavailable %j', (raw) =>
  expect(checkedPublishedPage(raw, owner)).toBeNull(),
);
it('repeated cursor never continues', () =>
  expect(checkedPublishedPage(envelope, owner, 'opaque_next')).toBeNull());
it.each(['', ['one', 'two'], 'bad cursor', 'valid\n', 'a'.repeat(2049)])(
  'malformed query no native read',
  async (cursor) => {
    expect(await readOwnPublished(cursor)).toEqual({ status: 'invalid' });
    expect(api).not.toHaveBeenCalled();
  },
);
it('current owner exact requested cursor, one native signed GET, recheck current owner without unrelated reads', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(envelope)
    .mockResolvedValueOnce(me);
  expect(await readOwnPublished('opaque_current')).toEqual({
    status: 'ready',
    owner,
    timeline: checkedPublishedPage(envelope, owner, 'opaque_current'),
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', options],
    ['/api/v1/posts/mine/page?limit=20&cursor=opaque_current', options],
    ['/api/v1/users/me', options],
  ]);
});
it('current exact first page genuine empty terminal, stale owner never returns rows', async () => {
  vi.mocked(api).mockResolvedValueOnce(me).mockResolvedValueOnce(end).mockResolvedValueOnce(me);
  expect(await readOwnPublished(undefined)).toEqual({
    status: 'ready',
    owner,
    timeline: { items: [], nextCursor: null },
  });
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(envelope)
    .mockResolvedValueOnce({ isSelf: true, userId: other });
  expect(await readOwnPublished(undefined)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: false });
  expect(await readOwnPublished(undefined)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(1);
});
it('exact INVALID_CURSOR vs transient and native denied, no legacy fallback or accidental second write', async () => {
  for (const [status, code, expected] of [
    [400, 'INVALID_CURSOR', 'invalid'],
    [400, 'VALIDATION_FAILED', 'unavailable'],
    [503, 'DEPENDENCY_UNAVAILABLE', 'unavailable'],
    [403, 'FORBIDDEN', 'denied'],
  ] as const) {
    vi.resetAllMocks();
    vi.mocked(api)
      .mockResolvedValueOnce(me)
      .mockRejectedValueOnce(new ApiError(status, { error: { code, message: 'Fixture' } }, ''));
    expect(await readOwnPublished('opaque_current')).toEqual({ status: expected });
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenNthCalledWith(
      2,
      '/api/v1/posts/mine/page?limit=20&cursor=opaque_current',
      options,
    );
  }
});

it('only explicit native true and exact personal current row offers audience change', () => {
  expect(
    checkedPublishedPage(
      { ...envelope, items: [{ ...post, viewerCanChangeStandaloneAudience: true }] },
      owner,
    )?.items[0]?.canChangeAudience,
  ).toBe(true);
  for (const row of [
    post,
    { ...post, viewerCanChangeStandaloneAudience: false },
    { ...post, viewerCanChangeStandaloneAudience: 'true' },
    { ...post, viewerCanChangeStandaloneAudience: true, audience: 'CUSTOM' },
    { ...pagePost, viewerCanChangeStandaloneAudience: true },
    { ...post, viewerCanChangeStandaloneAudience: true, communityId: other },
  ]) {
    expect(
      checkedPublishedPage({ ...envelope, items: [row] }, owner)?.items[0]?.canChangeAudience,
    ).toBe(false);
  }
});
