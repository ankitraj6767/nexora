import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { checkedAppealQueue, APPEAL_QUEUE_LIMIT } from './appeal-queue-read';
import { appealReviewContext } from './review-context';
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
  appealId: id(1),
  decisionId: id(2),
  status: 'RECEIVED',
  createdAt: '2026-12-25T00:00:00Z',
  slaDeadline: '2027-01-01T00:00:00Z',
  overdue: true,
  statement: 'Synthetic statement',
  canAssign: true,
  canDecide: true,
  originalDecision: { caseId: id(3), action: 'WARNING', policyRule: 'synthetic.rule' },
};
function fixture(raw: unknown, denied = false) {
  const read = vi.fn(() => {
    if (denied) return Promise.resolve({ status: 'forbidden' });
    const data = checkedAppealQueue(raw);
    return Promise.resolve(
      data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed queue' },
    );
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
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
    './appeal-queue-read': { readAppealQueue: read, APPEAL_QUEUE_LIMIT },
    './review-context': { appealReviewContext },
    './AppealReview': {
      AppealReview: ({
        appealId,
        original,
        canAssign,
      }: {
        appealId: string;
        original: unknown;
        canAssign: boolean;
      }) =>
        createElement(
          'button',
          null,
          'Synthetic review ' +
            appealId +
            ' ' +
            String(Boolean(original)) +
            ' ' +
            String(canAssign),
        ),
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
  return { render: () => out.default().then((tree) => renderToStaticMarkup(tree)) };
}
it('exact current native overdue and authorized original context, no speculative case read', async () => {
  const html = await fixture([
    { ...row, originalDecision: { ...row.originalDecision, internalRationale: 'not shown' } },
  ]).render();
  expect(html).toContain('Earliest deadline first. Up to 50 waiting appeals');
  expect(html).toContain('Overdue');
  expect(html).toContain('Synthetic statement');
  expect(html).toContain('synthetic.rule');
  expect(html).toContain('href="/cases/' + id(3) + '"');
  expect(html).toContain('data-prefetch="false"');
  expect(html).toContain('Synthetic review ' + id(1) + ' true true');
  expect(html).not.toContain('not shown');
});
it('valid incomplete row keeps exact authorized assignment only; unauthorized context stays read-only', async () => {
  const assign = await fixture([{ ...row, originalDecision: null }]).render();
  expect(assign).toContain('Original decision context is unavailable');
  expect(assign).toContain('Synthetic review ' + id(1) + ' false true');
  expect(assign).not.toContain('href="/cases/');
  const readonly = await fixture([{ ...row, canAssign: false, canDecide: false }]).render();
  expect(readonly).toContain('Read-only appeal');
  expect(readonly).not.toContain('synthetic.rule');
  expect(readonly).not.toContain('Synthetic review');
});
it('malformed pending or denied never fake empty or active review controls', async () => {
  for (const [f, message] of [
    [fixture([{ ...row, status: 'DECIDED' }]), 'Unconfirmed queue'],
    [fixture(null, true), 'forbidden appeals:appeal:read:any'],
  ] as const) {
    const html = await f.render();
    expect(html).toContain(message);
    expect(html).not.toContain('No appeals are waiting.');
    expect(html).not.toContain('Synthetic review');
  }
  expect(await fixture([]).render()).toContain('No appeals are waiting.');
});
