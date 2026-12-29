import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import {
  deleteComment,
  hideComment,
  approveComment,
  pinComment,
  reactToComment,
  revealMutedComment,
} from './comment-actions';
import { confirmedCommentReaction } from '@/lib/comment-receipt';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const post = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const comment = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const current = { userId: viewer };
const row = {
  id: comment,
  postId: post,
  authorId: other,
  isOwn: false,
  canModerate: true,
  depth: 0,
  state: 'PUBLISHED',
  pendingReview: false,
  pinned: false,
  replies: [],
};
const unknown = { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' };
const scoped = { ok: false, code: 'COMMENT_SCOPE_CHANGED' };
const readOptions = { expectedStatus: 200, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());

it.each([
  ['delete', deleteComment, 'DELETE', `/api/v1/comments/${comment}`],
  ['hide', hideComment, 'POST', `/api/v1/comments/${comment}/hide`],
] as const)(
  'own rendered %s requires exact native204 and no replay',
  async (_label, action, method, path) => {
    vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(undefined);
    expect(await action(post, comment, viewer)).toEqual({ ok: true });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', readOptions);
    expect(api).toHaveBeenNthCalledWith(2, path, {
      method,
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/p/${post}`);
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce(current).mockRejectedValueOnce(new Error('lost response'));
    expect(await action(post, comment, viewer)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(2);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it('retired owner cannot react, hide, delete, approve or pin', async () => {
  for (const action of [
    () => reactToComment(post, comment, 'LIKE', viewer),
    () => deleteComment(post, comment, viewer),
    () => hideComment(post, comment, viewer),
    () => approveComment(post, comment, viewer),
    () => pinComment(post, comment, true, 'OLDEST', 50, viewer),
  ]) {
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce({ userId: other });
    expect(await action()).toEqual(scoped);
    expect(api).toHaveBeenCalledTimes(1);
  }
});

it('reaction confirms exact own count and clear receipt with strict native200', async () => {
  const liked = { total: 2, breakdown: { LIKE: 1, LOVE: 1 }, ownReaction: 'LIKE' };
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(liked);
  expect(await reactToComment(post, comment, 'LIKE', viewer)).toEqual({ ok: true, state: liked });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/reactions/COMMENT/${comment}`, {
    method: 'PUT',
    body: { reactionType: 'LIKE' },
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
  vi.resetAllMocks();
  const cleared = { total: 1, breakdown: { LOVE: 1 } };
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(cleared);
  expect(await reactToComment(post, comment, undefined, viewer)).toEqual({
    ok: true,
    state: cleared,
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/reactions/COMMENT/${comment}`, {
    method: 'DELETE',
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
});

it.each([
  null,
  { total: 1, breakdown: { LIKE: 2 }, ownReaction: 'LIKE' },
  { total: 1, breakdown: { LIKE: 1 }, ownReaction: 'LOVE' },
  { total: 0, breakdown: {}, ownReaction: 'LIKE' },
  { total: -1, breakdown: { LIKE: -1 }, ownReaction: 'LIKE' },
])('invalid reaction aggregate stays unknown: %j', async (state) => {
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(state);
  expect(await reactToComment(post, comment, 'LIKE', viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('approval requires exact comment/post and published moderator receipt', async () => {
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(row);
  expect(await approveComment(post, comment, viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/comments/${comment}/approve`, {
    method: 'POST',
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
  for (const bad of [
    { ...row, id: other },
    { ...row, postId: other },
    { ...row, state: 'HELD' },
    { ...row, canModerate: false },
  ]) {
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(bad);
    expect(await approveComment(post, comment, viewer)).toEqual(unknown);
    expect(revalidatePath).not.toHaveBeenCalled();
  }
});
it('pin requires exact visible root, confirms correct receipt, then returns exact ordered authorized thread', async () => {
  const pinned = { ...row, pinned: true };
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce(pinned)
    .mockResolvedValueOnce([pinned]);
  expect(await pinComment(post, comment, true, 'NEWEST', 50, viewer)).toEqual({
    ok: true,
    thread: [pinned],
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${post}/comments?limit=50&sort=NEWEST`, {
    ...readOptions,
    onHeaders: expect.any(Function) as unknown,
  });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/comments/${comment}/pin`, {
    method: 'PUT',
    body: { pinned: true },
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenNthCalledWith(4, `/api/v1/posts/${post}/comments?limit=50&sort=NEWEST`, {
    ...readOptions,
    onHeaders: expect.any(Function) as unknown,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('pin of wrong/invisible root never writes; exact committed write with failed read never replays', async () => {
  for (const before of [[], [{ ...row, postId: other }], [{ ...row, depth: 1 }]]) {
    vi.resetAllMocks();
    vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(before);
    expect(await pinComment(post, comment, true, 'OLDEST', 20, viewer)).toEqual(scoped);
    expect(api).toHaveBeenCalledTimes(2);
  }
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce({ ...row, pinned: true })
    .mockRejectedValueOnce(new Error('read unavailable'));
  expect(await pinComment(post, comment, true, 'OLDEST', 20, viewer)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce({ ...row, pinned: false });
  expect(await pinComment(post, comment, true, 'OLDEST', 20, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('muted reveal reads only current viewer and exact requested post row, not extra bodies', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce([
      { ...row, body: 'Requested synthetic body' },
      { ...row, id: other, body: 'Other withheld words' },
    ]);
  expect(await revealMutedComment(post, comment, 'OLDEST', 20, viewer)).toEqual({
    ok: true,
    body: 'Requested synthetic body',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    `/api/v1/posts/${post}/comments?limit=20&sort=OLDEST&showMuted=true`,
    readOptions,
  );
  expect(confirmedCommentReaction({ total: 0, breakdown: {} }, undefined)).toBe(true);
});

it('pin preflight uses the originating later window but confirms first-page authoritative projection', async () => {
  const pinned = { ...row, pinned: true };
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce(pinned)
    .mockImplementationOnce((_path, options) => {
      options?.onHeaders?.(new Headers({ 'X-Next-Cursor': 'opaque_next' }));
      return Promise.resolve([pinned]);
    });
  expect(await pinComment(post, comment, true, 'NEWEST', 50, viewer, 'opaque_origin')).toEqual({
    ok: true,
    thread: [pinned],
    nextCursor: 'opaque_next',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    `/api/v1/posts/${post}/comments?limit=50&sort=NEWEST&cursor=opaque_origin`,
    { ...readOptions, onHeaders: expect.any(Function) as unknown },
  );
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/comments/${comment}/pin`, {
    method: 'PUT',
    body: { pinned: true },
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenNthCalledWith(4, `/api/v1/posts/${post}/comments?limit=50&sort=NEWEST`, {
    ...readOptions,
    onHeaders: expect.any(Function) as unknown,
  });
});
it('reveal reads the exact originating current page and returns only selected comment', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce([{ ...row, body: 'Visible selected body' }]);
  expect(await revealMutedComment(post, comment, 'OLDEST', 20, viewer, 'opaque_origin')).toEqual({
    ok: true,
    body: 'Visible selected body',
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    `/api/v1/posts/${post}/comments?limit=20&sort=OLDEST&cursor=opaque_origin&showMuted=true`,
    readOptions,
  );
});
