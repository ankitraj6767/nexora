import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { PublishedRead } from './published-read';
import { validCursor } from './published-read';
import { PollCard } from '../poll-card-test-fixture';
type Page = typeof import('./page').default;
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  pageId = '00000000-0000-4000-8000-000000000003',
  path = '/content/published';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
async function render(result: PublishedRead, cursor?: string | string[]) {
  const read = vi.fn().mockResolvedValue(result),
    links: { href: string; prefetch?: boolean }[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        children,
        prefetch,
      }: {
        href: string;
        children: ReactNode;
        prefetch?: boolean;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href }, children);
      },
    },
    '@/components/ui': {
      PageHeader: ({
        title,
        description,
        action,
      }: {
        title: string;
        description?: string;
        action?: ReactNode;
      }) => createElement(Fragment, null, createElement('h1', null, title), description, action),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, 'Denied: ' + what),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
    },
    '@/lib/format': { exactCount: (n: number) => String(n) },
    '../PollCard': { PollCard },
    './published-read': { readOwnPublished: read, validCursor, PUBLISHED_LIMIT: 20 },
  };
  const out = {} as { default: Page };
  const load = compileFunction(source, ['exports', 'require']) as (
    out: { default: Page },
    dep: (name: string) => unknown,
  ) => void;
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve({ cursor }) })),
    read,
    links,
  };
}
const post = {
  id,
  body: 'Own post <plain>',
  createdAt: '2027-01-03T00:30:00Z',
  edited: true,
  audience: 'PRIVATE' as const,
  pageUnavailable: false,
  reactionCount: 0,
  commentCount: 2,
  shareCount: 1,
  privacyLabel: 'Native privacy label',
  mediaLabel: 'Media returned: 1 · Ready: 1',
  canChangeAudience: false,
};
it('actual SSR exact sparse cursor continuation, UTC and explicit existing Insights/Page links only', async () => {
  const view = await render(
    {
      status: 'ready',
      owner,
      timeline: {
        items: [{ ...post, authorPage: { pageId, slug: 'synthetic-page', name: '\u2000\u3000' } }],
        nextCursor: 'opaque_next',
      },
    },
    'opaque_current',
  );
  expect(view.read).toHaveBeenCalledExactlyOnceWith('opaque_current');
  expect(view.html).toContain('Own post &lt;plain&gt;');
  expect(view.html).toContain('03 Jan 2027, 00:30 UTC');
  expect(view.html).toContain('@synthetic-page');
  expect(view.html).toContain('Only me');
  expect(view.html).toContain('0 reactions');
  expect(view.html).not.toContain('End of the current visible history.');
  expect(view.links).toEqual([
    { href: '/content', prefetch: false },
    { href: '/pages/' + pageId, prefetch: false },
    { href: '/content/' + id, prefetch: false },
    { href: path, prefetch: false },
    { href: path + '?cursor=opaque_next', prefetch: false },
  ]);
  expect(view.html).not.toContain('<button');
});
it('native empty terminal vs unavailable exact retry and invalid cursor restart, denied distinct', async () => {
  const empty = await render({ status: 'ready', owner, timeline: { items: [], nextCursor: null } });
  expect(empty.html).toContain('No published posts are visible on this page.');
  expect(empty.html).toContain('End of the current visible history.');
  const unavailable = await render({ status: 'unavailable' }, 'opaque_current');
  expect(unavailable.html).not.toContain('No published posts are visible');
  expect(unavailable.links).toContainEqual({
    href: path + '?cursor=opaque_current',
    prefetch: false,
  });
  const invalid = await render({ status: 'invalid' }, 'opaque_current');
  expect(invalid.html).toContain('This cursor is no longer valid');
  expect(invalid.links).not.toContainEqual({
    href: path + '?cursor=opaque_current',
    prefetch: false,
  });
  expect(invalid.links).toContainEqual({ href: path, prefetch: false });
  const denied = await render({ status: 'denied' });
  expect(denied.html).toContain('Denied: your published posts');
});
it('withheld publishing page remains unavailable; actual read-only poll has no vote action', async () => {
  const view = await render({
    status: 'ready',
    owner,
    timeline: {
      nextCursor: null,
      items: [
        {
          ...post,
          body: '',
          pageUnavailable: true,
          poll: {
            status: 'ready',
            summary: {
              question: 'Synthetic poll',
              multipleChoice: false,
              closesAt: '2027-01-04T12:00:00Z',
              closed: false,
              totalVotes: 2,
              resultsVisible: false,
              options: [{ label: 'First' }, { label: 'Second' }],
            },
          },
        },
      ],
    },
  });
  expect(view.html).toContain('Publishing page unavailable');
  expect(view.html).toContain('Option vote counts are withheld');
  expect(view.html).not.toContain('<button');
  expect(view.links).not.toContainEqual({ href: '/pages/' + pageId, prefetch: false });
});
it('native explicit eligible own post offers dedicated non-prefetched audience editor', async () => {
  const view = await render({
    status: 'ready',
    owner,
    timeline: { nextCursor: null, items: [{ ...post, canChangeAudience: true }] },
  });
  expect(view.links).toContainEqual({ href: '/content/' + id + '/audience', prefetch: false });
  expect(view.html).toContain('Change audience');
});
