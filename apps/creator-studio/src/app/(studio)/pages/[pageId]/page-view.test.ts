import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ManagedPageRead } from './page-read';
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
async function render(result: ManagedPageRead) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './page-read': { readManagedPage: read },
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
    'next/navigation': {
      notFound: () => {
        throw Error('missing fixture');
      },
    },
    '@/lib/format': {
      compactCount: (v: number) => String(v),
      relativeTime: (v: string) => v,
      shortDate: (v: string) => v,
    },
    './EditPageForm': {
      EditPageForm: ({ page }: { page: { id: string } }) =>
        createElement('button', null, 'Edit ' + page.id),
    },
    './PageStateControl': {
      PageStateControl: ({ page }: { page: { id: string } }) =>
        createElement('button', null, 'State ' + page.id),
    },
    './VerificationForm': {
      VerificationForm: ({ pageId }: { pageId: string }) =>
        createElement('button', null, 'Verify ' + pageId),
    },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    html: renderToStaticMarkup(await out.default({ params: Promise.resolve({ pageId: id }) })),
  };
}

const id = '00000000-0000-4000-8000-000000000002';
const owner = '00000000-0000-4000-8000-000000000001';
const date = '2026-12-26T00:00:00Z';
const page = {
  id,
  name: 'Synthetic page',
  slug: 'synthetic-page',
  state: 'PUBLISHED' as const,
  verified: false,
  followerCount: 0,
  viewerRole: 'ADMIN' as const,
  editable: {
    id,
    ownerId: owner,
    slug: 'synthetic-page',
    state: 'PUBLISHED' as const,
    role: 'ADMIN' as const,
    values: {
      name: 'Synthetic page',
      category: 'Business',
      description: '',
      contactEmail: '',
      contactPhone: '',
      contactAddress: '',
      websiteUrl: '',
      ctaType: '',
      ctaUrl: '',
    },
  },
};
it('exact admin page, native roster since, and empty history permits current-target verification', async () => {
  const result = await render({
    status: 'ready',
    page,
    roster: {
      status: 'ready',
      value: [{ userId: owner, handle: 'fixture', role: 'ADMIN', since: date }],
    },
    verification: { status: 'ready', value: [] },
  });
  expect(result.read).toHaveBeenCalledExactlyOnceWith(id);
  expect(result.html).toContain('Synthetic page');
  expect(result.html).toContain(date);
  expect(result.html).toContain('Edit ' + id);
  expect(result.html).toContain('Verify ' + id);
  expect(result.html).toContain('/pages/' + id + '/posts');
});
it('unavailable history does not offer verification, roster corrupt not false empty', async () => {
  const result = await render({
    status: 'ready',
    page,
    roster: { status: 'unavailable' },
    verification: { status: 'unavailable' },
  });
  expect(result.html).toContain('role roster could not be confirmed');
  expect(result.html).toContain('verification history could not be confirmed');
  expect(result.html).not.toContain('Verify ' + id);
  expect(result.html).not.toContain('No additional role holders');
});
it('editor/analyst renders actual role and no privileged edit or verification', async () => {
  for (const role of ['EDITOR', 'ANALYST'] as const) {
    const result = await render({
      status: 'ready',
      page: { ...page, viewerRole: role, editable: null },
      roster: { status: 'ready', value: [] },
      verification: null,
    });
    expect(result.html).toContain(role.toLowerCase() + ' role on this page');
    expect(result.html).not.toContain('Edit ' + id);
    expect(result.html).not.toContain('Verify ' + id);
  }
});
it('denied or unconfirmed page never renders forms, missing stays not found', async () => {
  for (const status of ['denied', 'unavailable'] as const) {
    const result = await render({ status });
    expect(result.html).toContain(
      status === 'denied' ? 'Denied: page management' : 'This page could not be confirmed',
    );
    expect(result.html).not.toContain('Edit ' + id);
  }
  await expect(render({ status: 'missing' })).rejects.toThrow('missing fixture');
});

it('unpublished page does not offer a public timeline link', async () => {
  const result = await render({
    status: 'ready',
    page: { ...page, state: 'UNPUBLISHED', editable: { ...page.editable, state: 'UNPUBLISHED' } },
    roster: { status: 'ready', value: [] },
    verification: { status: 'ready', value: [] },
  });
  expect(result.html).not.toContain('/pages/' + id + '/posts');
});
