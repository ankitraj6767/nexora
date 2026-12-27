import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { param } from '@/lib/read';
import {
  checkedRequestList,
  REQUEST_TYPES,
  REQUEST_STATUSES,
  type readRequestList as ReadRequestList,
} from './request-list-read';
import { eligible } from './request-receipt';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Exports = { default: typeof import('./page').default };
const load = compileFunction(source, ['exports', 'require']) as (
  out: Exports,
  require: (name: string) => unknown,
) => void;
const subject = '00000000-0000-4000-8000-000000000002';
const row = {
  id: '00000000-0000-4000-8000-000000000003',
  userId: subject,
  type: 'EXPORT',
  status: 'VERIFIED',
  createdAt: '2026-12-27T12:00:00Z',
  canCancel: true,
  canExpedite: false,
  canRerun: false,
  exportAvailable: false,
};
function fixture(raw: unknown, denied = false) {
  const read = vi.fn((filters: Parameters<typeof ReadRequestList>[0], cursor?: string) => {
    if (denied) return Promise.resolve({ status: 'forbidden' });
    const data = checkedRequestList(raw, filters, cursor);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed list' },
    );
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        prefetch,
        children,
      }: {
        href: string;
        prefetch: boolean;
        children: ReactNode;
      }) => createElement('a', { href, 'data-prefetch': String(prefetch) }, children),
    },
    '@/lib/format': format,
    '@/lib/read': { param },
    './request-list-read': { readRequestList: read, REQUEST_TYPES, REQUEST_STATUSES },
    './request-receipt': { eligible },
    './RequestControls': {
      RequestControls: () => createElement('button', null, 'Synthetic controls'),
    },
    '../Panel': {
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
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ReadFailure: ({
        result,
        permission,
      }: {
        result: { status: string; message?: string };
        permission: string;
      }) =>
        createElement('p', { role: 'alert' }, result.message ?? result.status + ' ' + permission),
    },
  };
  const out = {} as Exports;
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  return {
    read,
    render: (params: Record<string, string> = {}) =>
      out
        .default({ searchParams: Promise.resolve(params) })
        .then((tree) => renderToStaticMarkup(tree)),
  };
}
it('visible current native request only existing eligible controls, no raw export payload or speculative account route', async () => {
  const f = fixture({
    items: [{ ...row, archive: 'not shown' }],
    nextCursor: null,
    totalCount: null,
  });
  const html = await f.render({ type: 'EXPORT', status: 'VERIFIED', userId: subject });
  expect(html).toContain('Synthetic controls');
  expect(html).not.toContain('not shown');
  expect(html).toContain('data-prefetch="false"');
  expect(f.read).toHaveBeenCalledWith(
    { type: 'EXPORT', status: 'VERIFIED', userId: subject },
    undefined,
  );
  const bad = fixture({ items: [{ ...row, userId: 'bad' }], nextCursor: null, totalCount: null });
  expect(await bad.render()).not.toContain('Synthetic controls');
});
it('genuine empty continuation uses explicit document form; preserves filters and no prefetched audit read', async () => {
  const f = fixture({ items: [], nextCursor: 'next_123', totalCount: null });
  const html = await f.render({
    type: 'DELETION',
    status: 'VERIFIED',
    userId: subject,
    cursor: 'prior_123',
  });
  expect(html).toContain('No requests available on this page.');
  expect(html).toContain('Back to the first page');
  expect(html).toContain('name="cursor" value="next_123"');
  expect(html).toContain('name="type" value="DELETION"');
  expect(html).toContain('name="status" value="VERIFIED"');
  expect(html).toContain('name="userId" value="' + subject + '"');
  expect(html).not.toContain('href="/data-requests?');
});
it('denied, unavailable and invalid cursor never empty successful or active actions', async () => {
  for (const [f, message] of [
    [fixture(null, true), 'forbidden admin:data-request:execute'],
    [fixture({ items: [] }), 'Unconfirmed list'],
  ] as const) {
    const html = await f.render({ cursor: 'prior_123' });
    expect(html).toContain(message);
    expect(html).not.toContain('No requests available');
    expect(html).not.toContain('Synthetic controls');
  }
  const invalid = await fixture({ items: [], nextCursor: null, totalCount: null }).render({
    type: 'INVALID',
  });
  expect(invalid).toContain('Invalid type');
  expect(invalid).toContain('Unconfirmed list');
});
