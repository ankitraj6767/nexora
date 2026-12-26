import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommentView } from '@/lib/types';
import { confirmedCommentCreate } from '@/lib/comment-receipt';

const postId = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const parent = '33333333-3333-4333-8333-333333333333';
const id = '44444444-4444-4444-8444-444444444444';
const other = '55555555-5555-4555-8555-555555555555';
const receipt: CommentView = {
  id,
  postId,
  authorId: viewer,
  authorHandle: 'fixture',
  authorDisplayName: 'Fixture',
  parentCommentId: parent,
  depth: 1,
  body: 'Exact reply',
  state: 'HELD',
  pendingReview: true,
  isOwn: true,
  canReply: true,
  canModerate: false,
  pinned: false,
  reactionCount: 0,
  replyCount: 0,
  createdAt: '2026-12-25T12:00:00Z',
};
type Result = { ok: boolean; code?: string; comment?: CommentView; error?: string };
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
const source = ts.transpileModule(
  readFileSync(new URL('./useCommentSubmission.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
function mount() {
  let cursor = 0;
  let activeViewer = viewer;
  const slots: unknown[] = [];
  const createComment = vi.fn<(...args: unknown[]) => Promise<Result>>();
  const onConfirmed = vi.fn();
  const deps: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (p: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useEffect: (effect: () => void | (() => void)) => {
        effect();
      },
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => activeViewer },
    '@/lib/comment-receipt': { confirmedCommentCreate },
    './comment-actions': { createComment },
  };
  const exports = {} as typeof import('./useCommentSubmission');
  const load = compileFunction(source, ['exports', 'require']) as (
    mod: typeof exports,
    require: (key: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected comment submission dependency ' + key);
    return deps[key];
  });
  function render() {
    cursor = 0;
    return exports.useCommentSubmission({
      postId,
      viewerId: viewer,
      parentCommentId: parent,
      onConfirmed,
    });
  }
  return {
    render,
    createComment,
    onConfirmed,
    retire: () => {
      activeViewer = other;
      render();
    },
  };
}
it('lost receipt retains and freezes exact submitted text; repeat clicks/change/discard cannot issue another comment', async () => {
  const f = mount();
  const result = deferred<Result>();
  f.createComment.mockReturnValueOnce(result.promise);
  f.render().change('Exact reply');
  const submit = f.render().submit;
  submit();
  submit();
  expect(f.createComment).toHaveBeenCalledExactlyOnceWith(postId, 'Exact reply', parent, viewer);
  expect(f.render().pending).toBe(true);
  result.reject(new Error('lost'));
  await settle();
  expect(f.render()).toMatchObject({
    text: 'Exact reply',
    pending: false,
    unconfirmed: true,
    frozen: true,
  });
  f.render().change('different');
  f.render().discard();
  f.render().submit();
  expect(f.render().text).toBe('Exact reply');
  expect(f.createComment).toHaveBeenCalledTimes(1);
  expect(f.onConfirmed).not.toHaveBeenCalled();
});
it('only exact own held receipt clears the draft and reports the legitimate held state once', async () => {
  const f = mount();
  f.createComment.mockResolvedValueOnce({ ok: true, comment: receipt });
  f.render().change('Exact reply');
  f.render().submit();
  await settle();
  expect(f.render()).toMatchObject({ text: '', held: true, pending: false, unconfirmed: false });
  expect(f.onConfirmed).toHaveBeenCalledExactlyOnceWith(receipt, parent);
});
it('malformed success is uncertain, and a retired owner cannot clear or disclose a late result', async () => {
  const f = mount();
  f.createComment.mockResolvedValueOnce({ ok: true, comment: { ...receipt, authorId: other } });
  f.render().change('Exact reply');
  f.render().submit();
  await settle();
  expect(f.render()).toMatchObject({ text: 'Exact reply', unconfirmed: true });
  expect(f.onConfirmed).not.toHaveBeenCalled();
  const g = mount();
  const result = deferred<Result>();
  g.createComment.mockReturnValueOnce(result.promise);
  g.render().change('Exact reply');
  g.render().submit();
  g.retire();
  result.resolve({ ok: true, comment: receipt });
  await settle();
  expect(g.render().ownerMatches).toBe(false);
  expect(g.onConfirmed).not.toHaveBeenCalled();
  g.render().submit();
  expect(g.createComment).toHaveBeenCalledTimes(1);
});
