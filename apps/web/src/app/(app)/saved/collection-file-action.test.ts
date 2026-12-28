import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { fileOwnSavedPost, type FilingInput } from './collection-file-action';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewerId = '11111111-1111-4111-8111-111111111111',
  postId = '22222222-2222-4222-8222-222222222222',
  author = '33333333-3333-4333-8333-333333333333';
const name = 'Fixture destination',
  own = { userId: viewerId },
  selected = { id: postId, viewerBookmarked: true },
  defaultRow = { name: null, count: 1, isDefault: true },
  namedRow = { name, count: 1, isDefault: false };
const post = {
  ...selected,
  authorId: author,
  kind: 'TEXT',
  audience: 'PUBLIC',
  replySettings: 'EVERYONE',
  allowReshare: true,
  entities: [],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  canReply: true,
  isOwn: false,
  pendingApproval: false,
  createdAt: '2026-12-28T01:00:00Z',
};
const receipt = {
    postId,
    collection: name,
    savedAt: '2026-12-28T02:00:00.123456Z',
    created: false,
  },
  page = { items: [post], nextCursor: null, totalCount: null };
const scope = { expectedStatus: 200, noRetry: true, rejectRedirect: true },
  path = '/api/v1/posts/' + postId,
  collections = '/api/v1/bookmarks/collections';
const base: FilingInput = { viewerId, postId, destination: { mode: 'new', name } };
beforeEach(() => vi.resetAllMocks());
function before(rows: unknown = [defaultRow]) {
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce(selected)
    .mockResolvedValueOnce(rows);
}
it('explicit desired save to new named label, exact native200/current destination proof and no inferred original', async () => {
  before();
  vi.mocked(api)
    .mockResolvedValueOnce(receipt)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce([namedRow])
    .mockResolvedValueOnce(page);
  expect(await fileOwnSavedPost(base)).toEqual({
    kind: 'confirmed',
    collection: name,
    created: false,
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', scope],
    [path, scope],
    [collections, scope],
    [path + '/bookmark', { method: 'PUT', body: { collection: name }, ...scope }],
    ['/api/v1/users/me', scope],
    [collections, scope],
    ['/api/v1/bookmarks?limit=20&collection=Fixture+destination', scope],
  ]);
});
it('explicit default null, native created true re-save race accepted only exact current default row', async () => {
  before([namedRow]);
  vi.mocked(api)
    .mockResolvedValueOnce({ ...receipt, collection: undefined, created: true })
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce([defaultRow])
    .mockResolvedValueOnce(page);
  expect(await fileOwnSavedPost({ ...base, destination: { mode: 'default' } })).toEqual({
    kind: 'confirmed',
    collection: null,
    created: true,
  });
  expect(api).toHaveBeenNthCalledWith(4, path + '/bookmark', {
    method: 'PUT',
    body: { collection: null },
    ...scope,
  });
  expect(api).toHaveBeenLastCalledWith('/api/v1/bookmarks?limit=20&collection=', scope);
});
it('existing label must still exist on current preflight; no creation by inference', async () => {
  before();
  expect(await fileOwnSavedPost({ ...base, destination: { mode: 'existing', name } })).toEqual({
    kind: 'review',
  });
  expect(api).toHaveBeenCalledTimes(3);
});
it('old current owner and explicitly unsaved selected post never write', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: author });
  expect(await fileOwnSavedPost(base)).toEqual({ kind: 'retired' });
  expect(api).toHaveBeenCalledOnce();
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce({ ...selected, viewerBookmarked: false });
  expect(await fileOwnSavedPost(base)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(2);
});
it.each([
  undefined,
  { ...receipt, postId: author },
  { ...receipt, collection: 'other' },
  { ...receipt, savedAt: 'bad' },
  { ...receipt, created: 'true' },
])('invalid native receipt review only %#', async (value) => {
  before();
  vi.mocked(api).mockResolvedValueOnce(value);
  expect(await fileOwnSavedPost(base)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(4);
});
it.each([
  { items: [], nextCursor: 'older_cursor', totalCount: null },
  { items: [], nextCursor: null, totalCount: null },
  { items: [{ ...post, viewerBookmarked: false }], nextCursor: null, totalCount: null },
])('bounded fresh page absent/older is unknown, no broad scan or replay %#', async (value) => {
  before();
  vi.mocked(api)
    .mockResolvedValueOnce(receipt)
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce([namedRow])
    .mockResolvedValueOnce(value);
  expect(await fileOwnSavedPost(base)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(7);
});
it('lost receipt and post-commit current owner outage do not replay', async () => {
  before();
  vi.mocked(api).mockRejectedValueOnce(new Error('lost'));
  expect(await fileOwnSavedPost(base)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  before();
  vi.mocked(api)
    .mockResolvedValueOnce(receipt)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'fixture'));
  expect(await fileOwnSavedPost(base)).toEqual({ kind: 'review' });
  expect(api).toHaveBeenCalledTimes(5);
});
