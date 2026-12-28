import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ScheduledListRead } from './scheduled-list';
type Page = typeof import('./page').default;
const ownerId = '00000000-0000-4000-8000-000000000001';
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
async function render(result: ScheduledListRead, cursor?: string) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './scheduled-list': { readScheduledList: read },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      EmptyState: ({ title, body, action }: { title: string; body: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('p', null, title, body), action),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
    './ScheduledPostCard': {
      ScheduledPostCard: ({
        postId,
        ownerId,
        scheduledFor,
        body,
        privacyLabel,
        mediaLabel,
        placeLabel,
      }: {
        postId: string;
        ownerId: string;
        scheduledFor: string;
        body: string;
        privacyLabel: string;
        mediaLabel: string;
        placeLabel?: string;
      }) =>
        createElement(
          'li',
          { 'data-id': postId, 'data-owner': ownerId },
          `${body} ${scheduledFor} ${privacyLabel} ${mediaLabel} ${placeLabel ?? ''}`,
        ),
    },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve({ cursor }) })),
  };
}
it('exact queue rows and cursor display correct target and timestamp, existing composer link preserved', async () => {
  const post = {
    postId: '00000000-0000-4000-8000-000000000002',
    audience: 'PRIVATE' as const,
    body: 'Synthetic caption',
    privacyLabel: 'Reply setting: No other people. Reshare setting: Not allowed.',
    mediaLabel: 'Media returned: 1 · Processing: 1',
    placeLabel: 'Place: Synthetic plaza',
    scheduledFor: '2026-12-30T00:00:00Z',
  };
  const result = await render({
    status: 'ready',
    ownerId,
    page: { items: [post], nextCursor: 'later_cursor' },
  });
  expect(result.html).toContain('Synthetic caption 2026-12-30T00:00:00Z');
  expect(result.html).toContain(post.postId);
  expect(result.html).toContain('data-owner="' + ownerId + '"');
  expect(result.html).toContain(post.privacyLabel);
  expect(result.html).toContain(post.mediaLabel);
  expect(result.html).toContain(post.placeLabel);
  expect(result.html).toContain('Later posts');
  expect(result.html).toContain('cursor=later_cursor');
  expect(result.html).toContain('Write a post');
});
it('unknown stale cursor shows recovery, not false empty or scheduled controls', async () => {
  const result = await render(
    { status: 'unavailable', error: 'This scheduled page is no longer available.' },
    'stale-fixture',
  );
  expect(result.read).toHaveBeenCalledExactlyOnceWith('stale-fixture');
  expect(result.html).toContain('Back to the first page');
  expect(result.html).not.toContain('Nothing scheduled');
  expect(result.html).not.toContain('Scheduled posts waiting');
});
it('genuine empty, filtered next-page, and native denial are distinct', async () => {
  const empty = await render({ status: 'ready', ownerId, page: { items: [], nextCursor: null } });
  expect(empty.html).toContain('Nothing scheduled');
  const filtered = await render({
    status: 'ready',
    ownerId,
    page: { items: [], nextCursor: 'later_cursor' },
  });
  expect(filtered.html).toContain('No scheduled posts on this page');
  expect(filtered.html).toContain('Later posts');
  expect(filtered.html).not.toContain('Nothing scheduled');
  const denied = await render({ status: 'denied', error: 'Permission refused' });
  expect(denied.html).toContain('Denied: your scheduled posts');
  expect(denied.html).not.toContain('Nothing scheduled');
});
