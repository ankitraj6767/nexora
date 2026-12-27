import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { param } from '@/lib/read';
import { quarantineProvenance } from '@/lib/decision-provenance';
import { checkedCaseDetail } from './case-detail-read';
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
const at = '2026-12-27T12:00:00Z';
const summary = {
  caseId: id(1),
  reason: 'SPAM',
  severity: 2,
  queueName: 'SEV_STANDARD',
  priorityScore: 35,
  escalated: false,
  status: 'IN_REVIEW',
  targetType: 'POST',
  targetId: id(2),
  distinctReporters: 1,
  createdAt: at,
  slaDeadline: '2026-12-28T12:00:00Z',
  overdue: false,
};
const detail = {
  summary,
  reports: [{ reason: 'SPAM', detail: 'Synthetic report', withdrawn: false, createdAt: at }],
  subject: {
    userId: id(3),
    handle: null,
    activeStrikeWeight: 1.25,
    visibleStrikes: 10,
    priorCases: 25,
    distinctRecentReporters: 4,
  },
  priorDecisions: [],
  assignedToYou: true,
  policyVersion: 1,
  minimumRole: 'MODERATOR',
};
function fixture(raw: unknown, notfound = false) {
  const read = vi.fn((caseId: string) => {
    if (notfound) return Promise.resolve({ status: 'not-found' });
    const data = checkedCaseDetail(raw, caseId);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed case' },
    );
  });
  const notes = vi
    .fn()
    .mockResolvedValue({ status: 'ok', data: { items: [], nextCursor: null, totalCount: null } });
  const permissions = vi.fn().mockResolvedValue(new Set(['moderation:message:read:case']));
  const button = (label: string) =>
    function FixtureButton({ caseId, targetId }: { caseId: string; targetId?: string }) {
      return createElement('button', null, label + ' ' + caseId + (targetId ? ' ' + targetId : ''));
    };
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    '@/lib/read': { param },
    '@/lib/permissions': { callerPermissions: permissions },
    '@/lib/decision-provenance': { quarantineProvenance },
    '@/lib/case-notes': { readCaseNotes: notes },
    'next/navigation': {
      notFound: () => {
        throw Error('Not found');
      },
    },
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
    './case-detail-read': { readCaseDetail: read },
    './CaseContentReveal': { CaseContentReveal: button('Synthetic content') },
    './CaseMessagesReveal': { CaseMessagesReveal: button('Synthetic messages') },
    './DecisionForm': { DecisionForm: button('Synthetic decision') },
    './EscalateButton': { EscalateButton: button('Synthetic escalate') },
    './ReleaseButton': { ReleaseButton: button('Synthetic release') },
    './CaseNotes': { CaseNotes: button('Synthetic notes') },
    '../../Panel': {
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
      NoAccess: ({ permission }: { permission: string }) => createElement('p', null, permission),
      ReadFailure: ({ result }: { result: { status: string; message?: string } }) =>
        createElement('p', { role: 'alert' }, result.message ?? result.status),
    },
  };
  const out = {} as Exports;
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  return {
    notes,
    permissions,
    render: (caseId = summary.caseId, query: Record<string, string> = {}) =>
      out
        .default({ params: Promise.resolve({ caseId }), searchParams: Promise.resolve(query) })
        .then((tree) => renderToStaticMarkup(tree)),
  };
}
it('exact valid target renders existing assigned case controls and projected notes; no speculative account/detail read', async () => {
  const f = fixture({ ...detail, reports: [{ ...detail.reports[0], reporterId: id(99) }] });
  const html = await f.render(summary.caseId, { lock: id(8), notesCursor: 'prior' });
  expect(f.notes).toHaveBeenCalledWith(summary.caseId, 'prior');
  expect(f.permissions).not.toHaveBeenCalled();
  expect(html).toContain('Synthetic report');
  expect(html).not.toContain(id(99));
  expect(html).toContain('Synthetic content ' + summary.caseId + ' ' + summary.targetId);
  expect(html).toContain('Synthetic decision ' + summary.caseId);
  expect(html).toContain('Synthetic release ' + summary.caseId);
  expect(html).toContain('Visible strikes (up to 10)');
  expect(html).toContain('Recent prior cases (up to 25)');
  expect(html).toContain('handle unavailable');
  expect(html).toContain('data-prefetch="false"');
});
it('valid targetless legacy case keeps notes/release only, no content/message/decision/escalate or permission fanout', async () => {
  const f = fixture({ ...detail, summary: { ...summary, targetType: null, targetId: null } });
  const html = await f.render();
  expect(html).toContain('The original target is not available');
  expect(html).toContain('Synthetic notes');
  expect(html).toContain('Synthetic release');
  expect(html).not.toContain('Synthetic content');
  expect(html).not.toContain('Synthetic messages');
  expect(html).not.toContain('Synthetic decision');
  expect(html).not.toContain('Synthetic escalate');
  expect(f.permissions).not.toHaveBeenCalled();
});
it('wrong route or malformed receipt stops every dependent read and controls; native not-found preserved', async () => {
  const f = fixture({ ...detail, summary: { ...summary, caseId: id(9) } });
  const html = await f.render();
  expect(html).toContain('Unconfirmed case');
  expect(f.notes).not.toHaveBeenCalled();
  expect(f.permissions).not.toHaveBeenCalled();
  expect(html).not.toContain('Synthetic decision');
  expect(html).not.toContain('Synthetic report');
  await expect(fixture(null, true).render()).rejects.toThrow('Not found');
});
it('existing message path checks exact authorization separately and never uses generic content lookup', async () => {
  const f = fixture({ ...detail, summary: { ...summary, targetType: 'MESSAGE' } });
  const html = await f.render();
  expect(f.permissions).toHaveBeenCalledTimes(1);
  expect(html).toContain('Synthetic messages ' + summary.caseId);
  expect(html).not.toContain('Synthetic content');
});
