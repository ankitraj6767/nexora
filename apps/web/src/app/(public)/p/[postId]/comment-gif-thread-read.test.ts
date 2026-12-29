import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readConfirmedGifThread } from './comment-sort-actions';
import type { CommentView, MediaView } from '@/lib/types';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const postId = '11111111-1111-4111-8111-111111111111';
const viewerId = '22222222-2222-4222-8222-222222222222';
const commentId = '33333333-3333-4333-8333-333333333333';
const gifMediaId = '44444444-4444-4444-8444-444444444444';
const other = '55555555-5555-4555-8555-555555555555';
const scope = { postId, viewerId, commentId, gifMediaId, body: '' };
const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true };
const gif: MediaView = {
  id: gifMediaId,
  status: 'READY',
  kind: 'GIF',
  renditions: [
    {
      variant: 'ORIGINAL',
      contentType: 'image/gif',
      url: 'https://fixture.invalid/original',
      expiresAt: '2027-01-01T00:00:00Z',
      width: 32,
      height: 32,
      byteSize: 123,
    },
  ],
};
const row: CommentView = {
  id: commentId,
  postId,
  authorId: viewerId,
  authorHandle: 'fixture',
  authorDisplayName: 'Fixture',
  isOwn: true,
  body: '',
  depth: 0,
  pinned: false,
  reactionCount: 0,
  replyCount: 0,
  canReply: true,
  canModerate: true,
  collapsed: false,
  state: 'PUBLISHED',
  pendingReview: false,
  gif,
  createdAt: '2026-12-27T00:00:00Z',
  replies: [],
};
beforeEach(() => vi.resetAllMocks());

it('reads exact current owner and authorized existing sort, returns native fresh thread only after own GIF association matches', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId }).mockResolvedValueOnce([row]);
  expect(await readConfirmedGifThread(scope, 'OLDEST', 50)).toEqual({
    ok: true,
    sort: 'OLDEST',
    thread: [row],
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', exact);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${postId}/comments?limit=50&sort=OLDEST`, {
    ...exact,
    onHeaders: expect.any(Function) as unknown,
  });
  expect(api).toHaveBeenCalledTimes(2);
});
it('can confirm exact current nested reply, never invents placement', async () => {
  const actual = { ...row, parentCommentId: other, depth: 1 };
  const root = { ...row, id: other, gif: undefined, body: 'parent', replies: [actual] };
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId }).mockResolvedValueOnce([root]);
  expect(await readConfirmedGifThread({ ...scope, parentCommentId: other }, 'NEWEST', 20)).toEqual({
    ok: true,
    sort: 'NEWEST',
    thread: [root],
  });
});
it.each(
  [
    [],
    [row, row],
    [{ ...row, postId: other }],
    [{ ...row, id: other }],
    [{ ...row, authorId: other }],
    [{ ...row, gif: { ...gif, id: other } }],
    [{ ...row, gifUnavailable: true }],
    [{ ...row, body: 'different' }],
    [{ ...row, collapsed: true }],
    [{ ...row, depth: 1, parentCommentId: other }],
    [{ ...row, gif: { ...gif, renditions: [] } }],
  ].map((thread) => ({ thread })),
)('missing/mismatched/hidden/malformed current row cannot be projected %#', async ({ thread }) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId }).mockResolvedValueOnce(thread);
  expect(await readConfirmedGifThread(scope, 'OLDEST', 50)).toEqual({ ok: false });
  expect(api).toHaveBeenCalledTimes(2);
});
it('stale viewer cannot read any current scope, no anonymous fallback', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await readConfirmedGifThread(scope, 'OLDEST', 50)).toEqual({ ok: false, denied: true });
  expect(api).toHaveBeenCalledOnce();
});
it.each([401, 403, 404, 503])(
  'denial/unavailability never returns partial thread %s',
  async (status) => {
    vi.mocked(api)
      .mockResolvedValueOnce({ userId: viewerId })
      .mockRejectedValueOnce(new ApiError(status, undefined, 'fixture'));
    expect(await readConfirmedGifThread(scope, 'OLDEST', 50)).toEqual({
      ok: false,
      denied: [401, 403, 404].includes(status),
    });
    expect(api).toHaveBeenCalledTimes(2);
  },
);

it('checks later-page GIF in the originating current window only and retains its native cursor', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewerId })
    .mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers({ 'X-Next-Cursor': 'opaque_next' }));
      return Promise.resolve([row]);
    });
  expect(await readConfirmedGifThread(scope, 'OLDEST', 50, 'opaque_origin')).toEqual({
    ok: true,
    sort: 'OLDEST',
    thread: [row],
    nextCursor: 'opaque_next',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    `/api/v1/posts/${postId}/comments?limit=50&sort=OLDEST&cursor=opaque_origin`,
    { ...exact, onHeaders: expect.any(Function) as unknown },
  );
});
