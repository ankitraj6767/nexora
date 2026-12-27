import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as browse from '@/lib/content-browse';
import * as types from '@/lib/types';
import { param } from '@/lib/read';
import { isUuid } from '@/lib/validate';
import {
  checkedCaseBrowse,
  TARGET_CASE_BROWSE_LIMIT,
  type readCaseBrowse as ReadBrowse,
} from '../cases/case-browse-read';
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
function fixture(raw: unknown, denied = false) {
  const readCases = vi.fn(
    (filters: Parameters<typeof ReadBrowse>[0], cursor?: string, limit: 25 | 50 = 50) => {
      if (denied) return Promise.resolve({ status: 'forbidden' });
      const data = checkedCaseBrowse(raw, filters, cursor, limit);
      return Promise.resolve(
        data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed target cases' },
      );
    },
  );
  const permissions = vi.fn().mockResolvedValue(new Set(['moderation:case:create']));
  const reasons = vi
    .fn()
    .mockResolvedValue({ status: 'ok', data: [{ reason: 'SPAM', isCatchAll: false }] });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    '@/lib/read': { param, read: reasons },
    '@/lib/types': types,
    '@/lib/content-browse': browse,
    '@/lib/validate': { isUuid },
    '@/lib/permissions': { callerPermissions: permissions },
    'next/link': {
      default: ({
        href,
        prefetch,
        children,
      }: {
        href: string;
        prefetch?: boolean;
        children: ReactNode;
      }) => createElement('a', { href, 'data-prefetch': String(prefetch) }, children),
    },
    '../cases/case-browse-read': { readCaseBrowse: readCases, TARGET_CASE_BROWSE_LIMIT },
    './ContentBrowser': { ContentBrowser: () => createElement('p', null, 'Synthetic browse') },
    './ContentLookup': {
      ContentLookup: ({ targetId }: { targetId: string }) =>
        createElement('p', null, 'Synthetic lookup ' + targetId),
    },
    './OpenCaseForm': { OpenCaseForm: () => createElement('button', null, 'Synthetic open case') },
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
      ErrorState: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      NoAccess: ({ permission }: { permission: string }) => createElement('p', null, permission),
    },
  };
  const out = {} as Exports;
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  return {
    readCases,
    permissions,
    reasons,
    render: (params: Record<string, string> = {}) =>
      out
        .default({ searchParams: Promise.resolve(params) })
        .then((tree) => renderToStaticMarkup(tree)),
  };
}
it('selected supported target exact native metadata and separate non-prefetched case and authorized creation controls', async () => {
  const f = fixture({
    items: [{ ...row, body: 'not shown', reporterId: id(3) }],
    nextCursor: null,
    totalCount: null,
  });
  const html = await f.render({ targetType: 'POST', targetId: row.targetId });
  expect(f.readCases).toHaveBeenCalledWith(
    { targetType: 'POST', targetId: row.targetId },
    undefined,
    25,
  );
  expect(html).toContain('Synthetic lookup ' + row.targetId);
  expect(html).toContain('href="/cases/' + row.caseId + '"');
  expect(html).toContain('data-prefetch="false"');
  expect(html).toContain('Synthetic open case');
  expect(html).not.toContain('not shown');
  expect(html).not.toContain(id(3));
});
it('native empty continuation remains explicit and exact current target', async () => {
  const f = fixture({ items: [], nextCursor: 'next', totalCount: null });
  const html = await f.render({ targetType: 'POST', targetId: row.targetId, cursor: 'prior' });
  expect(html).toContain('No visible cases about this target on this page.');
  expect(html).toContain('Back to the first page');
  expect(html).toContain('name="targetType" value="POST"');
  expect(html).toContain('name="targetId" value="' + row.targetId + '"');
  expect(html).toContain('name="cursor" value="next"');
});
it('MEDIA lookup-only never reads unsupported case list, role or reasons; no invented empty result', async () => {
  const f = fixture([]);
  const html = await f.render({ targetType: 'MEDIA', targetId: row.targetId });
  expect(html).toContain('Synthetic lookup ' + row.targetId);
  expect(html).toContain('Media assets are lookup-only');
  expect(html).not.toContain('No visible cases about this target');
  expect(html).not.toContain('Synthetic open case');
  expect(f.readCases).not.toHaveBeenCalled();
  expect(f.permissions).not.toHaveBeenCalled();
  expect(f.reasons).not.toHaveBeenCalled();
});
it('wrong target or native denial cannot display unrelated case, lookup and existing creation authority separate', async () => {
  const f = fixture({ items: [{ ...row, targetId: id(7) }], nextCursor: null, totalCount: null });
  const html = await f.render({ targetType: 'POST', targetId: row.targetId });
  expect(html).toContain('Unconfirmed target cases');
  expect(html).not.toContain('/cases/' + row.caseId);
  expect(html).toContain('Synthetic lookup ' + row.targetId);
  expect(html).toContain('Synthetic open case');
  const denied = await fixture(null, true).render({ targetType: 'POST', targetId: row.targetId });
  expect(denied).toContain('forbidden moderation:case:read');
  expect(denied).not.toContain('No visible cases about this target');
});
