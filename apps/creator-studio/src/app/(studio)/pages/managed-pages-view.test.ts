import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ManagedPage, Read } from './managed-pages-read';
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
  result: Read<ManagedPage> | { status: 'invalid' },
  cursor?: string | string[],
) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './managed-pages-read': { readOwnManagedPages: read },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      PageStatePill: ({ state }: { state: string }) => createElement('span', null, state),
      VerifiedBadge: () => createElement('span', null, 'Verified badge'),
      EmptyState: ({ title, body, action }: { title: string; body: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('p', null, title, body), action),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
    '@/lib/format': { compactCount: (v: number) => String(v), relativeTime: (s: string) => s },
    '@/lib/audience-summary': { MANAGED_PAGE_LIMIT: 50 },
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

const id = '00000000-0000-4000-8000-000000000002';
const page = {
  id,
  name: 'Synthetic page',
  slug: 'synthetic-page',
  state: 'DRAFT' as const,
  verified: false,
  followerCount: 0,
  createdAt: '2026-12-26T00:00:00Z',
  viewerRole: 'ADMIN' as const,
};
it('valid actual bounded managed page renders draft, exact zero and target; no invented continuation', async () => {
  const result = await render({ status: 'ready', value: { items: [page], nextCursor: null } });
  expect(result.html).toContain('Synthetic page');
  expect(result.html).toContain('DRAFT');
  expect(result.html).toContain('/pages/' + id);
  expect(result.html).toContain('>0</span>');
  expect(result.html).toContain('Create page');
  expect(result.html).not.toContain('cursor=');
});
it('denied and unavailable not fake empty or create controls; actual empty offers create', async () => {
  for (const status of ['denied', 'unavailable'] as const) {
    const result = await render({ status });
    expect(result.html).not.toContain('No pages yet');
    expect(result.html).not.toContain('Create page');
    expect(result.html).toContain(
      status === 'denied' ? 'Denied: pages' : 'Your managed pages could not be confirmed',
    );
  }
  const empty = await render({ status: 'ready', value: { items: [], nextCursor: null } });
  expect(empty.html).toContain('No pages yet');
  expect(empty.html).toContain('Create your first page');
});

it('retains exact continuation while showing only returned rows and truthful empty older pages', async () => {
  const result = await render(
    { status: 'ready', value: { items: [page], nextCursor: 'opaque_next' } },
    'opaque_current',
  );
  expect(result.read).toHaveBeenCalledExactlyOnceWith('opaque_current');
  expect(result.html).toContain('/pages?cursor=opaque_next');
  expect(result.html).toContain('Back to the first page');
  expect(result.html).toContain('Synthetic page');
  const empty = await render(
    { status: 'ready', value: { items: [], nextCursor: 'opaque_next' } },
    'opaque_current',
  );
  expect(empty.html).toContain('No managed pages on this page');
  expect(empty.html).not.toContain('No pages yet');
  expect(empty.html).toContain('More managed pages');
  const invalid = await render({ status: 'invalid' }, 'stale');
  expect(invalid.html).toContain('This managed pages view is no longer available.');
  expect(invalid.html).toContain('Back to the first page');
  expect(invalid.html).not.toContain('Create page');
});
