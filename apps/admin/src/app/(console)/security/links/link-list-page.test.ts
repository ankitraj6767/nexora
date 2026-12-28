import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { checkedLinkFilters } from './link-list-read';
async function render(raw: Record<string, string | string[] | undefined>, result: unknown) {
  const readLinkList = vi.fn().mockResolvedValue(result);
  const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': format,
    './link-list-read': { checkedLinkFilters, readLinkList },
    '../../Panel': {
      Panel: ({
        title,
        description,
        action,
        children,
      }: {
        title: string;
        description?: string;
        action?: ReactNode;
        children: ReactNode;
      }) =>
        createElement(
          'section',
          null,
          createElement('h2', null, title),
          description,
          action,
          children,
        ),
      CursorPager: ({ params }: { params: { cursor?: string } }) =>
        createElement('p', null, params.cursor ? 'Synthetic back to first page' : ''),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ReadFailure: ({ result }: { result: { status: string } }) =>
        createElement('p', { role: 'alert' }, result.status),
    },
    './LinkTools': {
      LinkCheck: () => createElement('button', null, 'Synthetic link check'),
      AddLinkEntry: () => createElement('button', null, 'Synthetic add control'),
      EditLinkEntry: ({ entry }: { entry: { domain: string } }) =>
        createElement('button', null, 'Synthetic edit ' + entry.domain),
    },
  };
  const out = {} as { default: typeof import('./page').default };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      dep: (name: string) => unknown,
    ) => void
  )(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve(raw) })),
    readLinkList,
  };
}
it('authorized list shows stored not necessarily current verdict and exact existing action target', async () => {
  const entry = {
    id: '00000000-0000-4000-8000-000000000001',
    domain: 'synthetic.example',
    verdict: 'BLOCKED',
    reason: 'Synthetic note',
    createdBy: '00000000-0000-4000-8000-000000000002',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    expiresAt: '2026-12-26T00:00:00Z',
  };
  const result = await render(
    { verdict: 'BLOCKED', q: 'synthetic' },
    { status: 'ok', data: { items: [entry], nextCursor: null } },
  );
  expect(result.readLinkList).toHaveBeenCalledExactlyOnceWith({
    verdict: 'BLOCKED',
    q: 'synthetic',
  });
  expect(result.html).toContain('Stored: blocked');
  expect(result.html).toContain('including expired ones');
  expect(result.html).toContain('Synthetic edit synthetic.example');
  expect(result.html).toContain('Synthetic link check');
  expect(result.html).toContain('Synthetic add control');
});
it('invalid, denied or unavailable native read never mounts existing actions or invents empty list', async () => {
  const invalid = await render({ verdict: ['BLOCKED', 'ALLOWED'] }, { status: 'ok' });
  expect(invalid.readLinkList).not.toHaveBeenCalled();
  for (const result of [
    invalid,
    await render({ cursor: 'opaque' }, { status: 'forbidden' }),
    await render({ cursor: 'opaque' }, { status: 'error' }),
  ]) {
    expect(result.html).not.toContain('Synthetic add control');
    expect(result.html).not.toContain('Synthetic link check');
    expect(result.html).not.toContain('Synthetic edit');
    expect(result.html).not.toContain('No entries match');
    expect(result.html).toContain('Back to first page');
  }
});
it('exact empty later page retains safe recovery and true first empty is distinct', async () => {
  const later = await render(
    { cursor: 'opaque' },
    { status: 'ok', data: { items: [], nextCursor: null } },
  );
  expect(later.html).toContain('No entries on this page.');
  expect(later.html).toContain('Synthetic back to first page');
  const first = await render({}, { status: 'ok', data: { items: [], nextCursor: null } });
  expect(first.html).toContain('No entries match these filters.');
  expect(first.html).toContain('Synthetic add control');
});
