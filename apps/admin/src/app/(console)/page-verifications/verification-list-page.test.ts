import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { checkedVerificationQueue, VERIFICATION_QUEUE_LIMIT } from './verification-list-read';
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
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const row = {
  id: id(1),
  pageId: id(2),
  requestedBy: id(3),
  state: 'PENDING',
  createdAt: '2026-12-27T12:00:00Z',
};
function fixture(raw: unknown, denied = false) {
  const readQueue = vi.fn(() => {
    if (denied) return Promise.resolve({ status: 'forbidden' });
    const data = checkedVerificationQueue(raw);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed queue' },
    );
  });
  const readPage = vi.fn((pageId: string) => {
    if (pageId === id(2))
      return Promise.resolve({
        status: 'ok',
        data: {
          id: pageId,
          name: 'Synthetic visible page',
          slug: 'visible',
          category: 'OTHER',
          state: 'PUBLISHED',
          verified: false,
          followerCount: 0,
        },
      });
    if (pageId === id(4)) return Promise.resolve({ status: 'not-found' });
    if (pageId === id(6)) return Promise.resolve({ status: 'forbidden' });
    return Promise.resolve({ status: 'error', message: 'Synthetic unavailable' });
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    './verification-list-read': {
      readVerificationQueue: readQueue,
      readVerificationPage: readPage,
      VERIFICATION_QUEUE_LIMIT,
    },
    './VerificationControls': {
      DecideVerification: ({
        target,
      }: {
        target: { requestId: string; pageId: string; requestedBy: string; createdAt: string };
      }) =>
        createElement(
          'button',
          null,
          'Synthetic decision ' + target.requestId + ' ' + target.pageId,
        ),
    },
    './RevokeVerification': { default: () => createElement('button', null, 'Synthetic revoke') },
    '../Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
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
  return { readPage, render: () => out.default().then((tree) => renderToStaticMarkup(tree)) };
}
it('exact pending rows remain individually reviewable, per-page missing/denied/unknown no inferred draft', async () => {
  const rows = [
    row,
    { ...row, id: id(11), pageId: id(4) },
    { ...row, id: id(12), pageId: id(6) },
    { ...row, id: id(13), pageId: id(8) },
  ];
  const f = fixture(rows);
  const html = await f.render();
  expect(f.readPage.mock.calls).toEqual(rows.map((r) => [r.pageId]));
  expect(html).toContain('Up to 50 pending requests');
  expect(html).toContain('Synthetic visible page');
  expect(html).toContain('Page details were not found or are not visible.');
  expect(html).toContain('Page details were denied.');
  expect(html).toContain('Page details are unavailable.');
  expect(html).not.toContain('probably still a draft');
  for (const r of rows) expect(html).toContain('Synthetic decision ' + r.id + ' ' + r.pageId);
  expect(html).toContain('Synthetic revoke');
});
it('invalid queue or native denial never fan out metadata or render decision controls; existing independent revoke remains', async () => {
  for (const [f, message] of [
    [fixture([{ ...row, state: 'APPROVED' }]), 'Unconfirmed queue'],
    [fixture(null, true), 'forbidden pages:verification:decide:any'],
  ] as const) {
    const html = await f.render();
    expect(html).toContain(message);
    expect(f.readPage).not.toHaveBeenCalled();
    expect(html).not.toContain('Synthetic decision');
    expect(html).not.toContain('No verification requests are waiting');
    expect(html).toContain('Synthetic revoke');
  }
  expect(await fixture([]).render()).toContain('No verification requests are waiting.');
});
