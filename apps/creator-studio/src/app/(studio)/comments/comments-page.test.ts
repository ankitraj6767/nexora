import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { commentsHref, restrictionBoundary, RESTRICTED_SHOWN, readComments } from './comments-read';
type Page = typeof import('./page').default;
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  dep: (name: string) => unknown,
) => void;
async function render(
  result: Awaited<ReturnType<typeof readComments>>,
  params: { cursor?: string; before?: string; beforeId?: string } = {},
) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './comments-read': { readComments: read, commentsHref, restrictionBoundary, RESTRICTED_SHOWN },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      EmptyState: ({ title, body, action }: { title: string; body: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('p', null, title, body), action),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
    './CommentControlsForm': {
      CommentControlsForm: () => createElement('button', null, 'Settings fixture'),
    },
    './HeldCommentCard': {
      HeldCommentCard: ({
        comment,
      }: {
        comment: { commentId: string; postId: string; body: string };
      }) => createElement('div', { 'data-held': comment.commentId }, comment.postId, comment.body),
    },
    './ModerationButton': {
      ModerationButton: ({ fields }: { fields: { userId: string } }) =>
        createElement('button', { 'data-restriction': fields.userId }, 'Unrestrict fixture'),
    },
    './actions': { unrestrictAccount: () => {} },
    '@/lib/format': { shortDate: (s: string) => s },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve(params) })),
  };
}

const id = '00000000-0000-4000-8000-000000000003';
const post = '00000000-0000-4000-8000-000000000004';
const other = '00000000-0000-4000-8000-000000000005';
const date = '2026-12-26T00:00:00Z';
const comment = {
  commentId: id,
  postId: post,
  authorId: other,
  depth: 0,
  body: 'Synthetic held',
  heldReason: 'LIMITED' as const,
  createdAt: date,
};
const controls = {
  whoCanComment: 'EVERYONE' as const,
  holdForReviewFrom: 'NO_ONE' as const,
  blockedKeywords: [],
};
it('exact current comment/post and restriction controls; separate paging links preserve valid cursor boundary', async () => {
  const rights = Array.from({ length: 50 }, (_, i) => ({
    userId: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`,
    since: date,
  }));
  const result = await render(
    {
      held: { status: 'ready', value: { items: [comment], nextCursor: 'next_cursor' } },
      controls: { status: 'ready', value: controls },
      restricted: { status: 'ready', value: rights },
    },
    { cursor: 'current_cursor' },
  );
  expect(result.read).toHaveBeenCalledExactlyOnceWith('current_cursor', undefined, undefined);
  expect(result.html).toContain('data-held="' + id + '"');
  expect(result.html).toContain(post + 'Synthetic held');
  expect(result.html).toContain('Settings fixture');
  expect(result.html).toContain('data-restriction="' + rights[0]?.userId + '"');
  expect(result.html).toContain('cursor=next_cursor');
  expect(result.html).toContain('Older restrictions');
  expect(result.html).toContain(
    'cursor=current_cursor&amp;before=' +
      encodeURIComponent(date) +
      '&amp;beforeId=' +
      rights.at(-1)?.userId,
  );
});
it('unavailable and denied not fake empty; no unconfirmed control', async () => {
  const result = await render(
    {
      held: { status: 'unavailable' },
      controls: { status: 'denied' },
      restricted: { status: 'unavailable' },
    },
    { cursor: 'stale_cursor', before: 'bad', beforeId: id },
  );
  expect(result.html).toContain('Held comments could not be confirmed');
  expect(result.html).toContain('Denied: comment settings');
  expect(result.html).toContain('Your restricted accounts could not be confirmed');
  expect(result.html).not.toContain('Nothing waiting');
  expect(result.html).not.toContain('Settings fixture');
  expect(result.html).not.toContain('Unrestrict fixture');
  expect(result.html).toContain('Back to the start');
  expect(result.html).toContain('Back to the newest');
});
it('filtered empty held continuation and older restriction empty distinct; no falsely all-empty', async () => {
  const result = await render(
    {
      held: { status: 'ready', value: { items: [], nextCursor: 'next_cursor' } },
      controls: { status: 'ready', value: controls },
      restricted: { status: 'ready', value: [] },
    },
    { before: date, beforeId: id },
  );
  expect(result.html).toContain('No comments on this page');
  expect(result.html).toContain('Next page');
  expect(result.html).toContain('No restricted accounts on this page');
  expect(result.html).not.toContain('Nothing waiting');
  expect(result.html).not.toContain('restricted anyone');
});
