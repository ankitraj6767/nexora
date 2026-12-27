import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { param, queryOf } from '@/lib/read';
import {
  checkedSecuritySummary,
  checkedSecuritySignals,
  REVIEW_SIGNAL_TYPES,
  REVIEW_WINDOWS,
  type readSecuritySignals as ReadSignals,
} from './security-review-read';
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
const at = '2026-12-27T12:00:00Z',
  start = '2026-12-20T12:00:00Z';
const row = {
  id: id(99),
  type: 'SUSPICIOUS_LOGIN',
  subjectType: 'USER',
  subjectUserId: id(1),
  score: 0.42,
  detector: 'synthetic',
  occurrences: 3,
  status: 'OPEN',
  firstSeenAt: start,
  lastSeenAt: at,
  detail: { synthetic: 'example' },
};
const summary = {
  windowStart: start,
  generatedAt: at,
  groups: [
    {
      group: 'SUSPICIOUS_LOGINS',
      types: ['SUSPICIOUS_LOGIN', 'LOGIN_FAILURE_BURST', 'CREDENTIAL_STUFFING'],
      signals: 2,
      occurrences: 3,
      open: 1,
      lastSeenAt: at,
      byType: [{ type: row.type, signals: 2, occurrences: 3, accounts: 1 }],
      topAccounts: [{ userId: id(2), signals: 1, occurrences: 8, lastSeenAt: at }],
    },
    {
      group: 'SUSPECTED_BOTS',
      types: [
        'REGISTRATION_CLUSTER',
        'SIGNUP_VELOCITY_DEVICE',
        'DUPLICATE_CONTENT',
        'FOLLOW_CHURN',
        'BLOCKED_LINK',
        'SUSPICIOUS_LINK',
      ],
      signals: 0,
      occurrences: 0,
      open: 0,
      byType: [],
      topAccounts: [],
    },
    {
      group: 'ATO_SEQUENCES',
      types: ['ATO_SEQUENCE'],
      signals: 0,
      occurrences: 0,
      open: 0,
      byType: [],
      topAccounts: [],
    },
    {
      group: 'RATE_LIMIT_VIOLATIONS',
      types: ['RATE_LIMIT_VIOLATION'],
      signals: 0,
      occurrences: 0,
      open: 0,
      byType: [],
      topAccounts: [],
    },
  ],
};
function fixture(rawSummary: unknown, rawList: unknown, deny = false) {
  const readSummary = vi.fn((window: string) => {
    if (deny) return Promise.resolve({ status: 'forbidden' });
    const data = checkedSecuritySummary(rawSummary, window, 0);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed summary' },
    );
  });
  const readList = vi.fn((filters: Parameters<typeof ReadSignals>[0], cursor?: string) => {
    if (deny) return Promise.resolve({ status: 'forbidden' });
    const data = checkedSecuritySignals(rawList, filters, cursor);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed list' },
    );
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    '@/lib/read': { param, queryOf },
    'next/link': {
      default: ({
        href,
        prefetch,
        title,
        children,
      }: {
        href: string;
        prefetch?: boolean;
        title?: string;
        children: ReactNode;
      }) => createElement('a', { href, 'data-prefetch': String(prefetch), title }, children),
    },
    './security-review-read': {
      readSecuritySummary: readSummary,
      readSecuritySignals: readList,
      REVIEW_SIGNAL_TYPES,
      REVIEW_WINDOWS,
    },
    './SignalList': {
      SignalList: ({ signals }: { signals: { id: string }[] }) =>
        createElement(
          'div',
          null,
          signals.map((s) => createElement('p', { key: s.id }, 'Synthetic triage ' + s.id)),
        ),
    },
    '../Panel': {
      Panel: ({
        title,
        description,
        children,
        action,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
        action?: ReactNode;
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
    readSummary,
    readList,
    render: (params: Record<string, string> = {}) =>
      out
        .default({ searchParams: Promise.resolve(params) })
        .then((tree) => renderToStaticMarkup(tree)),
  };
}
it('current native window scope distinguished from list and accumulated occurrence ranking, no speculative risk read', async () => {
  const f = fixture(summary, { items: [row], nextCursor: null, totalCount: null });
  const html = await f.render({
    window: 'P7D',
    type: row.type,
    subjectUserId: row.subjectUserId,
    minScore: '0.4',
    cursor: 'prior',
  });
  expect(f.readSummary).toHaveBeenCalledWith('P7D');
  expect(f.readList).toHaveBeenCalledWith(
    { type: row.type, status: 'OPEN', subjectUserId: row.subjectUserId, minScore: '0.4' },
    'prior',
  );
  expect(html).toContain('Window applies to signals last seen since then');
  expect(html).toContain('not events within the window');
  expect(html).toContain('The summary window does not filter this list.');
  expect(html).toContain('Most recorded occurrences');
  expect(html).toContain('8 occurrence(s) across 1 signal(s)');
  expect(html).toContain('Filter the signal list by type across all dates');
  expect(html).toContain('data-prefetch="false"');
  expect(html).toContain('Synthetic triage ' + row.id);
});
it('genuine empty continuation explicit and preserves all filters independent summary outage', async () => {
  const f = fixture(null, { items: [], nextCursor: 'next', totalCount: null });
  const html = await f.render({
    window: 'P7D',
    type: row.type,
    status: 'ALL',
    subjectUserId: row.subjectUserId,
    minScore: '0.4',
    cursor: 'prior',
  });
  expect(html).toContain('Unconfirmed summary');
  expect(html).toContain('No signals available on this page.');
  expect(html).toContain('Back to the first page');
  for (const [name, value] of Object.entries({
    window: 'P7D',
    type: row.type,
    status: 'ALL',
    subjectUserId: row.subjectUserId,
    minScore: '0.4',
    cursor: 'next',
  }))
    expect(html).toContain('name="' + name + '" value="' + value + '"');
  expect(html).not.toContain('Synthetic triage');
});
it('malformed list or denial never false successful zero or triage controls', async () => {
  const malformed = await fixture(summary, {
    items: [{ ...row, subjectUserId: 'bad' }],
    nextCursor: null,
    totalCount: null,
  }).render();
  expect(malformed).toContain('Unconfirmed list');
  expect(malformed).not.toContain('No signals available');
  expect(malformed).not.toContain('Synthetic triage');
  const deny = await fixture(null, null, true).render();
  expect(deny).toContain('forbidden security:alert:read');
  expect(deny).not.toContain('Synthetic triage');
});
