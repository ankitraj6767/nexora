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
  checkedDeadLetterSummary,
  checkedDeadLetterList,
  DEAD_LETTER_STATUSES,
  type readDeadLetterList as ReadList,
} from './dead-letter-list-read';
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
  id: id(99),
  originalEventId: id(1),
  aggregateId: id(2),
  eventType: 'synthetic.Event',
  aggregateType: 'Synthetic',
  consumerName: 'example',
  attempts: 3,
  createdAt: '2026-12-27T12:00:00Z',
};
const summary = {
  unresolved: 5,
  oldestCreatedAt: row.createdAt,
  breakdown: [
    { eventType: row.eventType, consumerName: row.consumerName, count: 4 },
    { eventType: row.eventType, count: 3 },
  ],
  entries: [{ ...row, payload: 'not shown' }],
};
function fixture(rawSummary: unknown, rawList: unknown, deny = false) {
  const readSummary = vi.fn(() => {
    if (deny) return Promise.resolve({ status: 'forbidden' });
    const data = checkedDeadLetterSummary(rawSummary);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed summary' },
    );
  });
  const readList = vi.fn((filters: Parameters<typeof ReadList>[0], cursor?: string) => {
    if (deny) return Promise.resolve({ status: 'forbidden' });
    const data = checkedDeadLetterList(rawList, filters, cursor);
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
        prefetch: boolean;
        title?: string;
        children: ReactNode;
      }) => createElement('a', { href, 'data-prefetch': String(prefetch), title }, children),
    },
    './dead-letter-list-read': {
      readDeadLetterSummary: readSummary,
      readDeadLetterList: readList,
      DEAD_LETTER_STATUSES,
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
      Stat: ({ label, value }: { label: string; value: string }) =>
        createElement('p', null, label + ' ' + value),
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
it('global summary truthful despite selected entry filter, no sampled raw entry or speculative payload read', async () => {
  const f = fixture(summary, {
    items: [{ ...row, payload: 'not shown' }],
    nextCursor: null,
    totalCount: null,
  });
  const html = await f.render({ eventType: row.eventType, consumer: row.consumerName });
  expect(f.readSummary).toHaveBeenCalledWith();
  expect(f.readList).toHaveBeenCalledWith(
    { status: 'UNRESOLVED', eventType: row.eventType, consumer: row.consumerName },
    undefined,
  );
  expect(html).toContain('Global counts across every event type and consumer');
  expect(html).toContain('Unresolved 5');
  expect(html).toContain('Filters: synthetic.Event · example.');
  expect(html).toContain('Filter entries to this event across all consumers');
  expect(html).toContain('href="/dead-letters/' + row.id + '"');
  expect(html).toContain('data-prefetch="false"');
  expect(html).not.toContain('not shown');
});
it('valid empty continuation retains exact list filters and native summary failure independent', async () => {
  const f = fixture(null, { items: [], nextCursor: 'next', totalCount: null });
  const html = await f.render({ status: 'ALL', eventType: row.eventType, cursor: 'prior' });
  expect(html).toContain('Unconfirmed summary');
  expect(html).toContain('Nothing in the dead-letter queue matches on this page.');
  expect(html).toContain('Back to the first page');
  expect(html).toContain('name="status" value="ALL"');
  expect(html).toContain('name="cursor" value="next"');
  expect(html).toContain('name="eventType" value="' + row.eventType + '"');
});
it('malformed list or denied data remains unavailable, no false successful empty or detail links', async () => {
  const malformed = await fixture(summary, { items: [] }).render();
  expect(malformed).toContain('Unresolved 5');
  expect(malformed).toContain('Unconfirmed list');
  expect(malformed).not.toContain('Nothing in the dead-letter queue matches');
  const denied = await fixture(null, null, true).render();
  expect(denied).toContain('forbidden admin:dead-letter:read');
  expect(denied).not.toContain('Unresolved 0');
});
