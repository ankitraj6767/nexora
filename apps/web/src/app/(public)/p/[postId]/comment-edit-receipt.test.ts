import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { revalidatePath } from 'next/cache';
import { editComment } from './comment-actions';
import {
  canEditOwnComment,
  confirmedCommentEdit,
  type CommentEditScope,
} from '@/lib/comment-receipt';
import { getCommentEditWindow } from '@/lib/meta';
import type { CommentView } from '@/lib/types';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const post = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const parent = '55555555-5555-4555-8555-555555555555';
const scope: CommentEditScope = {
  postId: post,
  viewerId: viewer,
  commentId: id,
  createdAt: '2026-12-25T12:00:00Z',
  previousEditedAt: '2026-12-25T12:00:01.000001Z',
  previousBody: 'Original',
  parentCommentId: parent,
};
const receipt: CommentView = {
  id,
  postId: post,
  authorId: viewer,
  authorDisplayName: 'Fixture',
  authorHandle: 'fixture',
  parentCommentId: parent,
  depth: 1,
  isOwn: true,
  body: 'Revised\n\ncomment',
  createdAt: scope.createdAt,
  editedAt: '2026-12-25T12:00:01.000002Z',
  state: 'PUBLISHED',
  pendingReview: false,
  reactionCount: 2,
  replyCount: 1,
  pinned: false,
  canReply: true,
  canModerate: false,
  replies: [],
};
const draft = ' Revised\n\n\ncomment ';
const unknown = { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' };
beforeEach(() => vi.resetAllMocks());

it('reads actual configured edit window, rejects absent/invalid config and offers only current author within strict boundary', async () => {
  vi.mocked(api).mockResolvedValueOnce({ commentEditWindowSeconds: 3600 });
  expect(await getCommentEditWindow()).toBe(3600);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/meta/config', {
    anonymous: true,
    cache: 'no-store',
    expectedStatus: 200,
    rejectRedirect: true,
  });
  const before = Date.parse(scope.createdAt) + 3599_000;
  expect(canEditOwnComment(receipt, viewer, 3600, before)).toBe(true);
  expect(canEditOwnComment(receipt, viewer, 3600, before + 1000)).toBe(false);
  expect(canEditOwnComment(receipt, other, 3600, before)).toBe(false);
  expect(canEditOwnComment(receipt, viewer, undefined, before)).toBe(false);
  vi.mocked(api).mockResolvedValueOnce({ commentEditWindowSeconds: '3600' });
  expect(await getCommentEditWindow()).toBeUndefined();
});
it('exact native PATCH200 author receipt verifies body, post/parent and nanosecond revision without replay', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(receipt);
  expect(await editComment(scope, draft)).toEqual({ ok: true, comment: receipt });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/comments/${id}`, {
    method: 'PATCH',
    body: { body: receipt.body },
    expectedStatus: 200,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('re-screened held receipt is truthful; a silently held published projection does not expose policy', () => {
  expect(
    confirmedCommentEdit({ ...receipt, state: 'HELD', pendingReview: true }, scope, draft),
  ).toBe(true);
  expect(confirmedCommentEdit(receipt, scope, draft)).toBe(true);
  expect(
    confirmedCommentEdit({ ...receipt, state: 'HELD', pendingReview: false }, scope, draft),
  ).toBe(false);
});
it.each([
  undefined,
  { ...receipt, id: other },
  { ...receipt, postId: other },
  { ...receipt, authorId: other },
  { ...receipt, isOwn: false },
  { ...receipt, parentCommentId: other },
  { ...receipt, body: 'Wrong' },
  { ...receipt, editedAt: scope.previousEditedAt },
  { ...receipt, editedAt: 'bad' },
  { ...receipt, createdAt: '2026-12-20T12:00:00Z' },
])('mismatched native200 is unconfirmed, never replaces old replies/body: %j', async (bad) => {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(bad);
  expect(await editComment(scope, draft)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it('old viewer and lost response cannot replay or claim success', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await editComment(scope, draft)).toEqual({ ok: false, code: 'COMMENT_SCOPE_CHANGED' });
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockRejectedValueOnce(new Error('lost'));
  expect(await editComment(scope, draft)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('confirmed edit overlays only author fields while preserving real replies, then retires on acknowledgment or owner change', () => {
  const text = ts.transpileModule(
    readFileSync(new URL('./CommentEditControl.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  let slot: unknown = null;
  const deps: Record<string, unknown> = {
    react: {
      useState: () => [
        slot,
        (next: unknown) => {
          slot = next;
        },
      ],
    },
    'react/jsx-runtime': {},
    '@/i18n/client': {},
    '@/lib/comment-receipt': {},
    './comment-actions': {},
    './useCommentRowOperation': {},
  };
  const exports = {} as typeof import('./CommentEditControl');
  (
    compileFunction(text, ['exports', 'require']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected edit projection dependency ' + key);
    return deps[key];
  });
  const original = {
    ...receipt,
    body: scope.previousBody,
    editedAt: scope.previousEditedAt,
    replies: [{ ...receipt, id: other, parentCommentId: id }],
    reactionCount: 9,
  };
  const render = (source: CommentView, owner: string = viewer) =>
    exports.useCommentEditProjection(source, owner);
  render(original).accept(receipt);
  expect(render({ ...original }).comment).toMatchObject({
    body: receipt.body,
    editedAt: receipt.editedAt,
    reactionCount: 9,
    replies: original.replies,
  });
  const latest = { ...original, body: 'Other real revision', editedAt: '2026-12-25T12:00:02Z' };
  expect(render(latest).comment).toEqual(latest);
  expect(render(original).comment).toEqual(original);
  render(original).accept(receipt);
  expect(render({ ...original, isOwn: false }, other).comment.body).toBe(scope.previousBody);
  expect(render(original).comment).toEqual(original);
  render(original).accept(receipt);
  expect(render(receipt).comment).toEqual(receipt);
  expect(render(original).comment).toEqual(original);
});

it('captures only present local draft text or attachment on retirement, and clearing avoids recovery after cancel or receipt', () => {
  const text = ts.transpileModule(
    readFileSync(new URL('./CommentEditControl.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  let slot: { current: unknown } | undefined;
  let cleanup: (() => void) | undefined;
  function unmount() {
    cleanup?.();
  }
  const deps: Record<string, unknown> = {
    react: {
      useRef(value: unknown) {
        return (slot ??= { current: value });
      },
      useEffect(effect: () => () => void) {
        cleanup ??= effect();
      },
    },
    'react/jsx-runtime': {},
    '@/i18n/client': {},
    '@/lib/comment-receipt': {},
    './comment-actions': {},
    './useCommentRowOperation': {},
  };
  const exports = {} as typeof import('./CommentEditControl');
  (
    compileFunction(text, ['exports', 'require']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected recovery dependency ' + key);
    return deps[key];
  });
  const recover = vi.fn();
  exports.useRetiredCommentDraft({ text: '' }, recover);
  exports.useRetiredCommentDraft({ text: 'typed draft', attachment: true }, recover);
  unmount();
  expect(recover).toHaveBeenCalledExactlyOnceWith({ text: 'typed draft', attachment: true });
  for (const draft of [
    { text: 'cancelled' },
    { text: 'confirmed receipt', attachment: true },
    { text: '' },
  ]) {
    slot = undefined;
    cleanup = undefined;
    const clear = exports.useRetiredCommentDraft(draft, recover);
    clear();
    unmount();
  }
  expect(recover).toHaveBeenCalledTimes(1);
});
