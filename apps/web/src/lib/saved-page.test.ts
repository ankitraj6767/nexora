import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  exactSavedCollections,
  exactSavedPage,
  readSavedPage,
  savedCollectionName,
} from './saved-page';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  id = '33333333-3333-4333-8333-333333333333',
  nextId = '44444444-4444-4444-8444-444444444444';
const name = 'Read later + & एक',
  collections = [
    { name, count: 4, isDefault: false },
    { count: 7, isDefault: true },
  ];
const post = {
  id,
  authorId: other,
  kind: 'TEXT',
  audience: 'PUBLIC',
  body: 'Fixture saved post',
  replySettings: 'EVERYONE',
  allowReshare: true,
  entities: [],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  canReply: true,
  isOwn: false,
  pendingApproval: false,
  viewerBookmarked: true,
  createdAt: '2026-12-27T01:00:00Z',
};
const neighbor = { ...post, id: nextId, createdAt: '2026-12-27T00:00:00Z' };
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const scope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
function actor() {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner }).mockResolvedValueOnce(collections);
}
beforeEach(() => vi.resetAllMocks());
it('native exact own collection names preserve case/Unicode, default receipt null omission and actual raw saved counts', () => {
  expect(savedCollectionName(name)).toBe(true);
  expect(savedCollectionName('Read later')).toBe(true);
  expect(savedCollectionName(' Read later')).toBe(false);
  expect(savedCollectionName('  ')).toBe(false);
  expect(savedCollectionName('x'.repeat(61))).toBe(false);
  expect(exactSavedCollections(collections)).toEqual([
    { name, count: 4, isDefault: false },
    { name: null, count: 7, isDefault: true },
  ]);
  expect(
    exactSavedCollections([
      { name: 'Label', count: 1, isDefault: false },
      { name: 'label', count: 2, isDefault: false },
    ]),
  ).not.toBeNull();
});
it.each(
  [
    [{ name: 'label', count: 1, isDefault: true }],
    [{ name: null, count: 2, isDefault: false }],
    [{ name: 'label', count: 0, isDefault: false }],
    [{ name: 'label', count: 1 }],
    [...collections, { name, count: 2, isDefault: false }],
    [...collections, { name: null, count: 2, isDefault: true }],
  ].map((value) => ({ value })),
)('malformed collection receipt is unavailable %#', ({ value }) =>
  expect(exactSavedCollections(value)).toBeNull(),
);
it('native current visible page preserves saved bookmark order, not post creation time; explicit concurrent false is omitted and continuation remains', () => {
  expect(exactSavedPage(envelope([post, neighbor], 'older_opaque'))).toEqual({
    items: [post, neighbor],
    nextCursor: 'older_opaque',
  });
  expect(exactSavedPage(envelope([{ ...post, viewerBookmarked: false }], 'older_opaque'))).toEqual({
    items: [],
    nextCursor: 'older_opaque',
  });
  expect(exactSavedPage(envelope([{ ...post, viewerBookmarked: false }, neighbor], null))).toEqual({
    items: [neighbor],
    nextCursor: null,
  });
});
it.each([
  envelope([{ ...post, viewerBookmarked: undefined }]),
  envelope([{ ...post, viewerBookmarked: 'true' }]),
  envelope([post, post]),
  envelope([{ ...post, id: 'not uuid' }]),
  envelope([{ ...post, createdAt: 'not timestamp' }]),
  envelope([], 'same'),
  envelope([], 'bad?cursor'),
  { items: [], nextCursor: null, totalCount: 0 },
  { items: [], nextCursor: null },
])('malformed native page never represents an empty saved list %#', (value) =>
  expect(exactSavedPage(value, 'same')).toBeNull(),
);
it.each([undefined, '', name])(
  'current actor + exact named/default/all scope, no broadened fallback %#',
  async (collection) => {
    actor();
    vi.mocked(api).mockResolvedValueOnce(envelope([post], 'next_opaque'));
    expect(await readSavedPage(owner, collection, 'previous_opaque')).toMatchObject({
      kind: 'ready',
      viewerId: owner,
      collection,
      page: { items: [post], nextCursor: 'next_opaque' },
    });
    const q = new URLSearchParams({ limit: '20' });
    if (collection !== undefined) q.set('collection', collection);
    q.set('cursor', 'previous_opaque');
    expect(vi.mocked(api).mock.calls).toEqual([
      ['/api/v1/users/me', scope],
      ['/api/v1/bookmarks/collections', scope],
      ['/api/v1/bookmarks?' + q.toString(), scope],
    ]);
  },
);
it.each([undefined, '', name])(
  'native old/expired cursor explicit first read preserves exact verified own filter %#',
  async (collection) => {
    actor();
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        400,
        { error: { code: 'INVALID_CURSOR', message: 'Fixture invalid cursor' } },
        'fixture',
      ),
    );
    const href =
      collection === undefined
        ? '/saved'
        : '/saved?' + new URLSearchParams({ collection }).toString();
    expect(await readSavedPage(owner, collection, 'old_opaque')).toEqual({
      kind: 'invalid-cursor',
      recovery: { kind: 'first', href },
    });
    expect(api).toHaveBeenCalledTimes(3);
  },
);
it('ambiguous collection/cursor does not trigger any private read; changed actor never reads private collections', async () => {
  expect(await readSavedPage(owner, [name, ''], undefined)).toEqual({
    kind: 'unavailable',
    recovery: null,
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await readSavedPage(owner, name, undefined)).toEqual({ kind: 'denied', recovery: null });
  expect(api).toHaveBeenCalledOnce();
});
it('unknown named label cannot become a private query or reflected retry; malformed cursor only fresh verified first scope', async () => {
  actor();
  expect(await readSavedPage(owner, 'Unknown fixture', undefined)).toEqual({
    kind: 'unavailable',
    recovery: { kind: 'review-all', href: '/saved' },
  });
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  actor();
  expect(await readSavedPage(owner, name, 'bad?cursor')).toEqual({
    kind: 'invalid-cursor',
    recovery: {
      kind: 'first',
      href: '/saved?' + new URLSearchParams({ collection: name }).toString(),
    },
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('native timeout allows exact current scoped document read only, not mutation or anonymous fallback', async () => {
  actor();
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await readSavedPage(owner, name, 'older_opaque')).toEqual({
    kind: 'unavailable',
    recovery: {
      kind: 'retry',
      href:
        '/saved?' + new URLSearchParams({ collection: name, cursor: 'older_opaque' }).toString(),
    },
  });
  expect(api).toHaveBeenCalledTimes(3);
});
