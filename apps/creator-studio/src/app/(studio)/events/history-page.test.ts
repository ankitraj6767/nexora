import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { HostedRead } from './history-read';
import { validCursor } from './history-read';
type Page = typeof import('./page').default;
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  path = '/events';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
async function render(result: HostedRead, cursor?: string | string[]) {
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
    './history-read': { readHostedEvents: read, validCursor, EVENT_LIMIT: 20 },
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

it('filtered-empty native page preserves current continuation and no inferred creation', async () => {
  const v = await render(
    { status: 'ready', owner, page: { items: [], nextCursor: 'opaque_next', filtered: 2 } },
    'opaque_current',
  );
  expect(v.read).toHaveBeenCalledExactlyOnceWith('opaque_current');
  expect(v.html).toContain('No personal hosted events on this page.');
  expect(v.html).toContain('More may be available');
  expect(v.html).toContain('It cannot confirm an earlier unverified creation request.');
  expect(v.links).toEqual([
    { href: '/events/new', prefetch: false },
    { href: path, prefetch: false },
    { href: path + '?cursor=opaque_next', prefetch: false },
  ]);
});
it('actual SSR exact UTC native visible title/state/count, no host hydration or write controls', async () => {
  const v = await render({
    status: 'ready',
    owner,
    page: {
      nextCursor: null,
      filtered: 0,
      items: [
        {
          id,
          title: 'Synthetic event',
          startsAt: '2027-01-03T00:30:00Z',
          endsAt: null,
          state: 'COMPLETED',
          visibility: 'PRIVATE',
          goingCount: 1,
          interestedCount: 0,
          canEditText: false,
        },
      ],
    },
  });
  expect(v.html).toContain('Synthetic event');
  expect(v.html).toContain('03 Jan 2027, 00:30 UTC');
  expect(v.html).toContain('Completed');
  expect(v.html).toContain('1 going');
  expect(v.html).not.toContain('<button');
});
it('unavailable exact retry and invalid restart distinct, denied with no event controls', async () => {
  const unavailable = await render({ status: 'unavailable' }, 'opaque_current');
  expect(unavailable.html).not.toContain('No personal hosted events');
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
  const denied = await render({ status: 'denied' });
  expect(denied.html).toContain('Denied: your hosted events');
  expect(denied.links).toEqual([]);
});

it('scheduled personal hosted event has explicit non-prefetched text editing entry', async () => {
  const v = await render({
    status: 'ready',
    owner,
    page: {
      nextCursor: null,
      filtered: 0,
      items: [
        {
          id,
          title: 'Future event',
          startsAt: '2027-01-03T00:30:00Z',
          endsAt: null,
          state: 'SCHEDULED',
          visibility: 'PRIVATE',
          goingCount: 1,
          interestedCount: 0,
          canEditText: true,
        },
      ],
    },
  });
  expect(v.links).toContainEqual({ href: '/events/' + id + '/edit', prefetch: false });
  expect(v.html).toContain('Edit event text');
});
