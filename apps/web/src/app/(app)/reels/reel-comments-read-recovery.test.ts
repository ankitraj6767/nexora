import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommentView } from '@/lib/types';

type Panel = typeof import('./ReelComments').ReelComments;
type Read = typeof import('./reel-comment-actions').reelComments;
type ReadResult = Awaited<ReturnType<Read>>;
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  role?: string;
  comment?: CommentView;
};
type Effect = () => undefined | (() => void);
const postId = 'fixture-post';
const row = {
  id: 'fixture-root',
  postId,
  authorId: 'fixture-author',
  authorHandle: 'fixture-account',
  authorDisplayName: 'Synthetic creator',
  depth: 0,
  body: 'Synthetic comment',
  reactionCount: 0,
  replyCount: 0,
  state: 'PUBLISHED',
  pendingReview: false,
  pinned: false,
  canReply: false,
  isOwn: false,
  canModerate: false,
  createdAt: '2026-12-11T20:00:00Z',
} satisfies CommentView;

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./ReelComments.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ReelComments.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { ReelComments: Panel },
  dependency: (scope: string) => unknown,
) => void;

function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}

function text(node: ReactNode): string {
  if (typeof node === 'string') return node;
  return isValidElement<Props>(node)
    ? Children.toArray(node.props.children).map(text).join('')
    : '';
}

function setup() {
  const states: unknown[] = [];
  let index = 0;
  let effect: Effect | undefined;
  let cleanup: (() => void) | undefined;
  const read = vi.fn<Read>();
  const writes = vi.fn();
  const source = {} as { ReelComments: Panel };
  const deps: Record<string, unknown> = {
    react: {
      useCallback: (callback: unknown) => callback,
      useState: (value: unknown) => {
        const i = index++;
        if (!(i in states)) states[i] = value;
        return [
          states[i],
          (change: unknown) => {
            states[i] =
              typeof change === 'function'
                ? (change as (previous: unknown) => unknown)(states[i])
                : change;
          },
        ];
      },
      useRef: (value: unknown) => {
        const i = index++;
        if (!(i in states)) states[i] = { current: value };
        return states[i];
      },
      useEffect: (next: Effect) => {
        effect = next;
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: () => null },
    '@/lib/format': {},
    '@/i18n/client': { useT: () => (key: string) => key },
    '../../_ui/Dialog': { Dialog: () => null },
    '../Avatar': { Avatar: () => null },
    '@/app/(public)/p/[postId]/comment-actions': {
      createComment: writes,
      deleteComment: writes,
      reactToComment: writes,
    },
    '@/app/(public)/p/[postId]/useCommentRowOperation': {},
    '@/app/(public)/p/[postId]/CommentEditControl': {},
    '@/app/(public)/p/[postId]/CommentGif': {
      CommentGif: () => null,
      CommentGifAttachment: () => null,
    },
    '@/lib/comment-receipt': {},
    '@/app/(public)/p/[postId]/useCommentSubmission': {
      useCommentSubmission: () => ({ ownerMatches: true, frozen: false }),
    },
    './reel-comment-actions': { reelComments: read },
  };
  load(source, (scope) => {
    if (!(scope in deps)) throw new Error('Unexpected detached reel panel dependency');
    return deps[scope];
  });
  return {
    read,
    writes,
    render(open = true) {
      index = 0;
      const tree = nodes(source.ReelComments({ postId, open, onClose: () => undefined }));
      return {
        labels: tree.map(text),
        buttons: tree.filter((node) => node.type === 'button'),
        alerts: tree.filter((node) => node.props.role === 'alert').map(text),
        comments: tree.flatMap((node) => (node.props.comment ? [node.props.comment.id] : [])),
      };
    },
    commit() {
      cleanup?.();
      cleanup = effect?.();
    },
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const good = (result: ReadResult['page']): ReadResult => ({ ok: true, page: result });
const fail = () => new Error('Synthetic transport details should never be rendered');

it('settles a rejected initial read to the local Retry, then recovers the selected order', async () => {
  const f = setup();
  f.read.mockRejectedValueOnce(fail());
  f.render();
  f.commit();
  await flush();
  const state = f.render();
  expect(state.alerts).toEqual(['reels.commentsLoadErrorcommon.retry']);
  const retry = state.buttons.find((node) => text(node) === 'common.retry');
  expect(retry).toBeDefined();
  f.read.mockResolvedValueOnce(good({ comments: [row], canComment: false }));
  retry?.props.onClick?.();
  await flush();
  expect(f.render().comments).toEqual(['fixture-root']);
  expect(f.read.mock.calls).toEqual([
    [postId, 'RELEVANT', null],
    [postId, 'RELEVANT', null],
  ]);
  expect(f.writes).not.toHaveBeenCalled();
});

it('re-enables only the failed More cursor, keeping first-page rows and deduping the retry', async () => {
  const f = setup();
  f.read.mockResolvedValueOnce(good({ comments: [row], nextCursor: 'fixture-cursor' }));
  f.render();
  f.commit();
  await flush();
  f.read.mockRejectedValueOnce(fail());
  f
    .render()
    .buttons.find((node) => text(node) === 'common.more')
    ?.props.onClick?.();
  expect(f.render().buttons.find((node) => text(node) === 'common.loading')?.props.disabled).toBe(
    true,
  );
  await flush();

  const failed = f.render();
  expect(failed.comments).toEqual(['fixture-root']);
  expect(failed.alerts).toEqual(['reels.commentsLoadError']);
  const more = failed.buttons.find((node) => text(node) === 'common.more');
  expect(more?.props.disabled).toBe(false);
  f.read.mockResolvedValueOnce(good({ comments: [row, { ...row, id: 'fixture-next' }] }));
  more?.props.onClick?.();
  await flush();
  expect(f.render().comments).toEqual(['fixture-root', 'fixture-next']);
  expect(f.read.mock.calls).toEqual([
    [postId, 'RELEVANT', null],
    [postId, 'RELEVANT', 'fixture-cursor'],
    [postId, 'RELEVANT', 'fixture-cursor'],
  ]);
  expect(f.writes).not.toHaveBeenCalled();
});

it('retains the existing structured failure message', async () => {
  const f = setup();
  f.read.mockResolvedValueOnce({ ok: false, error: 'Synthetic existing action message' });
  f.render();
  f.commit();
  await flush();
  expect(f.render().alerts).toEqual(['Synthetic existing action messagecommon.retry']);
  expect(f.writes).not.toHaveBeenCalled();
});
