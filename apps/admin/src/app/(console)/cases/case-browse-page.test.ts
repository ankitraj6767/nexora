import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { param } from '@/lib/read';
import { CASE_STATUSES, LIST_TARGET_TYPES } from '@/lib/types';
import {
  checkedCaseBrowse,
  CASE_BROWSE_LIMIT,
  type readCaseBrowse as ReadBrowse,
} from './case-browse-read';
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
  caseId: id(99),
  reason: 'SPAM',
  severity: 2,
  queueName: 'SEV_STANDARD',
  priorityScore: 35,
  escalated: false,
  status: 'OPEN',
  targetType: 'POST',
  targetId: id(2),
  distinctReporters: 1,
  createdAt: '2026-12-27T12:00:00Z',
  slaDeadline: '2026-12-28T12:00:00Z',
  overdue: false,
};
function fixture(raw: unknown, deny = false, catalogue = true) {
  const read = vi.fn((filters: Parameters<typeof ReadBrowse>[0], cursor?: string) => {
    if (deny) return Promise.resolve({ status: 'forbidden' });
    const data = checkedCaseBrowse(raw, filters, cursor);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed list' },
    );
  });
  const reasons = vi
    .fn()
    .mockResolvedValue(
      catalogue
        ? { status: 'ok', data: [{ reason: 'SPAM', isCatchAll: false }] }
        : { status: 'error', message: 'Unknown catalogue' },
    );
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
    '@/lib/types': { CASE_STATUSES, LIST_TARGET_TYPES },
    './case-browse-read': { readCaseBrowse: read, CASE_BROWSE_LIMIT },
    '../queues/queue-read': { checkedReasons: () => [], readQueueSection: reasons },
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
    reasons,
    render: (params: Record<string, string> = {}) =>
      out
        .default({ searchParams: Promise.resolve(params) })
        .then((tree) => renderToStaticMarkup(tree)),
  };
}
it('metadata-only actual existing detail link; no raw target/reporter/subject ids or controls', async () => {
  const f = fixture({
    items: [
      {
        ...row,
        reporterId: id(4),
        subjectUserId: id(3),
        detail: 'private fixture',
        assignedToYou: true,
      },
    ],
    nextCursor: null,
    totalCount: null,
  });
  const html = await f.render();
  expect(html).toContain('Opening a case runs separate current access and evidence checks');
  expect(html).toContain('the list does not grant permission to claim or decide');
  expect(html).toContain('href="/cases/' + row.caseId + '"');
  expect(html).toContain('1 of up to 50 visible rows');
  expect(html).not.toContain(row.targetId);
  expect(html).not.toContain(id(3));
  expect(html).not.toContain(id(4));
  expect(html).not.toContain('private fixture');
  expect(html).not.toContain('Claim case');
  expect(html).not.toContain('DecisionForm');
});
it('genuine empty continuation explicit and preserves all selected known filters, no global total', async () => {
  const f = fixture({ items: [], nextCursor: 'next', totalCount: null });
  const selected = {
    status: 'OPEN',
    reason: 'SPAM',
    targetType: 'POST',
    targetId: row.targetId,
    subjectUserId: id(3),
  };
  const html = await f.render({ ...selected, cursor: 'prior' });
  expect(f.read).toHaveBeenCalledWith(selected, 'prior');
  expect(html).toContain('No visible cases match on this page.');
  expect(html).toContain('Back to the first page');
  for (const [name, value] of Object.entries({ ...selected, cursor: 'next' }))
    expect(html).toContain('name="' + name + '" value="' + value + '"');
  expect(html).not.toContain('href="/cases?');
});
it('native denied/malformed/invalid target filter never fake empty; unavailable reason retains existing selection', async () => {
  const denied = await fixture(null, true).render();
  expect(denied).toContain('forbidden moderation:case:read');
  expect(denied).not.toContain('No visible cases match');
  const invalid = await fixture(
    { items: [], nextCursor: null, totalCount: null },
    false,
    false,
  ).render({ targetId: row.targetId, reason: 'SPAM' });
  expect(invalid).toContain('Unconfirmed list');
  expect(invalid).toContain('native reason catalogue is unavailable');
  expect(invalid).toContain('type="hidden" name="reason" value="SPAM"');
});
