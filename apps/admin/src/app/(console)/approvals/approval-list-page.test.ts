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
  checkedApprovalList,
  APPROVAL_STATUSES,
  type readApprovalList as ReadApprovalList,
} from './approval-list-read';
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
const requester = '00000000-0000-4000-8000-000000000003';
const reviewer = '00000000-0000-4000-8000-000000000004';
const row = {
  id: '00000000-0000-4000-8000-000000000005',
  targetUserId: subject,
  requesterId: requester,
  action: 'ACCOUNT_BAN',
  scope: 'ACCOUNT_BAN',
  status: 'PENDING',
  createdAt: '2026-12-27T12:00:00Z',
  expiresAt: '2026-12-28T12:00:00Z',
  justification: 'Synthetic reason',
};
type Self = { status: 'ok'; data: string } | { status: 'error'; message: string };
function fixture(raw: unknown, denied = false, self: Self = { status: 'ok', data: reviewer }) {
  const read = vi.fn((filters: Parameters<typeof ReadApprovalList>[0], cursor?: string) => {
    if (denied) return Promise.resolve({ status: 'forbidden' });
    const data = checkedApprovalList(raw, filters, cursor);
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
    './approval-list-read': { readApprovalList: read, APPROVAL_STATUSES },
    '../users/[userId]/account-detail-read': { readAccountSelf: () => Promise.resolve(self) },
    './ApprovalControls': {
      ApprovalControls: ({ actor }: { actor: string }) =>
        createElement('button', null, 'Synthetic controls ' + actor),
    },
    './RequestForms': {
      RequestForms: ({ actor }: { actor: string }) =>
        createElement('button', null, 'Synthetic request form ' + actor),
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

it('exact current self owns withdrawal or independent decision without role inference', async () => {
  const data = { items: [{ ...row, payload: 'not shown' }], nextCursor: null, totalCount: null };
  const own = await fixture(data, false, { status: 'ok', data: requester }).render();
  expect(own).toContain('Withdraw');
  expect(own).toContain('Synthetic controls ' + requester);
  expect(own).not.toContain('not shown');
  expect(own).toContain('data-prefetch="false"');
  const other = await fixture(data).render();
  expect(other).toContain('Decide');
  expect(other).toContain('Synthetic controls ' + reviewer);
  expect(other).toContain('Synthetic request form ' + reviewer);
  const unavailable = await fixture(data, false, {
    status: 'error',
    message: 'Unknown self',
  }).render();
  expect(unavailable).toContain('Current reviewer identity is not confirmed');
  expect(unavailable).not.toContain('Synthetic controls');
  expect(unavailable).not.toContain('Synthetic request form');
});
it('all explicitly preserved, genuine empty continuation forms do not prefetch audited read', async () => {
  const f = fixture({ items: [], nextCursor: 'next_123', totalCount: null });
  const html = await f.render({ status: 'ALL', targetUserId: subject, cursor: 'prior_123' });
  expect(f.read).toHaveBeenCalledWith({ status: undefined, targetUserId: subject }, 'prior_123');
  expect(html).toContain('No requests on this page.');
  expect(html).toContain('Back to the first page');
  expect(html).toContain('name="status" value="ALL"');
  expect(html).toContain('name="targetUserId" value="' + subject + '"');
  expect(html).toContain('name="cursor" value="next_123"');
  expect(html).not.toContain('href="/approvals?');
});
it('native denial/malformed independent of valid current self; no fake empty or decision controls', async () => {
  for (const [f, message] of [
    [fixture(null, true), 'forbidden admin:approval:grant'],
    [fixture({ items: [] }), 'Unconfirmed list'],
  ] as const) {
    const html = await f.render({ cursor: 'prior_123' });
    expect(html).toContain(message);
    expect(html).not.toContain('No pending requests');
    expect(html).not.toContain('Synthetic controls');
  }
  const invalid = await fixture({ items: [], nextCursor: null, totalCount: null }).render({
    status: 'INVALID',
  });
  expect(invalid).toContain('Invalid status');
  expect(invalid).toContain('Unconfirmed list');
});
