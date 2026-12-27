import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { createComment } from './comment-actions';
import { confirmedCommentCreate } from '@/lib/comment-receipt';
import type { CommentView } from '@/lib/types';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const postId = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const parent = '33333333-3333-4333-8333-333333333333';
const id = '44444444-4444-4444-8444-444444444444';
const current = { userId: viewer };
const receipt = {
  id,
  postId,
  authorId: viewer,
  authorHandle: 'fixture',
  authorDisplayName: 'Fixture',
  reactionCount: 0,
  replyCount: 0,
  canReply: true,
  canModerate: false,
  pinned: false,
  collapsed: false,
  replies: [],
  isOwn: true,
  depth: 0,
  body: 'Exact\n\ncomment',
  state: 'PUBLISHED',
  pendingReview: false,
  createdAt: '2026-12-25T12:00:00Z',
};
const scope = { postId, viewerId: viewer, body: '  Exact\n\n\ncomment  ' };
const unknown = { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());

it('confirms exact current author root 201 with normalized body and no mutation replay', async () => {
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(receipt);
  expect(await createComment(postId, scope.body, undefined, viewer)).toEqual({
    ok: true,
    comment: receipt,
  });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/posts/${postId}/comments`, {
    method: 'POST',
    body: { body: receipt.body },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/p/${postId}`);
});

it('a held reply is confirmed only for exact own author and exact requested parent; no silent restriction inference', async () => {
  const held = {
    ...receipt,
    parentCommentId: parent,
    depth: 1,
    state: 'HELD',
    pendingReview: true,
  };
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(held);
  expect(await createComment(postId, scope.body, parent, viewer)).toEqual({
    ok: true,
    comment: held,
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    `/api/v1/posts/${postId}/comments`,
    expect.objectContaining({ body: { body: receipt.body, parentCommentId: parent } }),
  );
  const published = { ...held, state: 'PUBLISHED', pendingReview: false } as CommentView;
  expect(confirmedCommentCreate(published, { ...scope, parentCommentId: parent })).toBe(true);
});

it.each([
  null,
  {},
  { ...receipt, id: 'wrong' },
  { ...receipt, authorId: parent },
  { ...receipt, isOwn: false },
  { ...receipt, postId: parent },
  { ...receipt, parentCommentId: parent },
  { ...receipt, body: 'Different' },
  { ...receipt, state: 'HELD', pendingReview: false },
  { ...receipt, state: 'PUBLISHED', pendingReview: true },
  { ...receipt, createdAt: 'bad' },
])('mismatched 201 never clears a draft or creates a new write: %j', async (bad) => {
  vi.mocked(api).mockResolvedValueOnce(current).mockResolvedValueOnce(bad);
  expect(await createComment(postId, scope.body, undefined, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('retired viewer, malformed input and lost write fail closed', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: parent });
  expect(await createComment(postId, scope.body, undefined, viewer)).toEqual({
    ok: false,
    code: 'COMMENT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  expect(await createComment(postId, ' ', undefined, viewer)).toEqual({
    ok: false,
    code: 'COMMENT_SCOPE_CHANGED',
  });
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce(current).mockRejectedValueOnce(new Error('lost'));
  expect(await createComment(postId, scope.body, undefined, viewer)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});

const gifId = '55555555-5555-4555-8555-555555555555';
const gif = {
  id: gifId,
  kind: 'GIF',
  status: 'READY',
  renditions: [
    {
      variant: 'ORIGINAL',
      contentType: 'image/gif',
      url: 'https://media.example.invalid/synthetic',
      expiresAt: '2027-01-01T00:00:00Z',
      width: 32,
      height: 32,
      byteSize: 12,
    },
  ],
};
it.each([undefined, false, 'true', 1])(
  'default off or malformed capability never posts a GIF comment: %s',
  async (value) => {
    vi.mocked(api)
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce({ capabilities: { gifComments: value } });
    expect(await createComment(postId, '', undefined, viewer, gifId)).toEqual({
      ok: false,
      code: 'COMMENT_GIF_UNAVAILABLE',
    });
    expect(api).toHaveBeenCalledTimes(3);
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it('confirms GIF-only exact native own attachment, no caption substitution', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ capabilities: { gifComments: true } })
    .mockResolvedValueOnce(gif)
    .mockResolvedValueOnce({ ...receipt, body: '', gif });
  expect(await createComment(postId, '', undefined, viewer, gifId)).toEqual({
    ok: true,
    comment: { ...receipt, body: '', gif },
  });
  expect(api).toHaveBeenNthCalledWith(5, `/api/v1/posts/${postId}/comments`, {
    method: 'POST',
    body: { body: '', gifMediaId: gifId },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([
  undefined,
  { ...gif, id: parent },
  { ...gif, status: 'PROCESSING' },
  { ...gif, renditions: [] },
  { ...gif, renditions: [{ ...gif.renditions[0], contentType: 'image/jpeg' }] },
])('never confirms the wrong or flattened receipt, even with exact own text %j', async (bad) => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ capabilities: { gifComments: true } })
    .mockResolvedValueOnce(gif)
    .mockResolvedValueOnce({ ...receipt, gif: bad });
  expect(await createComment(postId, scope.body, undefined, viewer, gifId)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(5);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('a processing or foreign/unavailable asset cannot make a text-only comment by omission', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ capabilities: { gifComments: true } })
    .mockResolvedValueOnce({ ...gif, status: 'PROCESSING' });
  expect(await createComment(postId, scope.body, undefined, viewer, gifId)).toEqual({
    ok: false,
    code: 'COMMENT_GIF_UNAVAILABLE',
  });
  expect(api).toHaveBeenCalledTimes(4);
});
