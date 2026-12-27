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
  checkedAuditEntries,
  type readAuditEntries as ReadAuditEntries,
} from './audit-entries-read';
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
const actor = '00000000-0000-4000-8000-000000000001';
const subject = '00000000-0000-4000-8000-000000000002';
const at = '2026-12-27T12:00:00.123456789Z';
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const row = {
  id: id(99),
  occurredAt: at,
  actorId: actor,
  actorRoles: ['ADMIN'],
  actorType: 'STAFF',
  action: 'future.exact.action',
  outcome: 'ALLOWED',
  targetUserId: subject,
  justification: 'Synthetic note',
  beforeState: { state: 'prior' },
  afterState: { state: 'new' },
  requestId: 'not shown',
};
function fixture(raw: unknown, denied = false) {
  const read = vi.fn((filters: Parameters<typeof ReadAuditEntries>[0]) => {
    if (denied) return Promise.resolve({ status: 'forbidden' });
    const data = checkedAuditEntries(raw, filters);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed audit page' },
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
    './audit-entries-read': { readAuditEntries: read },
    './VerifyChain': {
      VerifyChain: () => createElement('button', null, 'Verify integrity fixture'),
    },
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
  return {
    read,
    render: (params: Record<string, string> = {}) =>
      out
        .default({ searchParams: Promise.resolve(params) })
        .then((tree) => renderToStaticMarkup(tree)),
  };
}
it('existing integrity control remains; current filters and exact paired boundary are explicit audited GET forms', async () => {
  const raw = Array.from({ length: 51 }, (_, i) => ({
    ...row,
    id: id(99 - i),
    justification: 'Synthetic note ' + i,
  }));
  const f = fixture(raw);
  const html = await f.render({
    action: row.action,
    actorId: actor,
    targetUserId: subject,
    before: at,
    beforeId: id(100),
  });
  expect(f.read).toHaveBeenCalledWith({
    action: row.action,
    actorId: actor,
    targetUserId: subject,
    before: at,
    beforeId: id(100),
  });
  expect(html).toContain('Verify integrity fixture');
  expect(html).toContain('50 row(s) on this page');
  expect(html).toContain('aria-label="Audit trail pagination"');
  expect(html).toContain('name="beforeId" value="' + id(50) + '"');
  expect(html).toContain('name="action" value="' + row.action + '"');
  expect(html).toContain('name="actorId" value="' + actor + '"');
  expect(html).toContain('name="targetUserId" value="' + subject + '"');
  expect(html).toContain('Back to the newest');
  expect(html).not.toContain('Synthetic note 50');
  expect(html).not.toContain('not shown');
  expect(html).not.toContain('href="/audit?');
  expect(html).toContain('data-prefetch="false"');
  expect(html).toContain('prior');
  expect(html).toContain('new');
});
it('native denial and malformed receipt independent of current integrity; no false successful zero', async () => {
  for (const [f, message] of [
    [fixture(null, true), 'forbidden audit:log:search'],
    [fixture({ items: [] }), 'Unconfirmed audit page'],
  ] as const) {
    const html = await f.render();
    expect(html).toContain('Verify integrity fixture');
    expect(html).toContain(message);
    expect(html).not.toContain('0 row(s)');
    expect(html).not.toContain('Nothing matched');
  }
  const html = await fixture([]).render({ before: at });
  expect(html).toContain('0 row(s) on this page');
  expect(html).toContain('Nothing matched on this page.');
  expect(html).toContain('timestamp-only boundary');
  expect(html).toContain('Back to the newest');
});
