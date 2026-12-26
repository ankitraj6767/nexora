import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import * as format from '@/lib/format';
import { checkedPendingReviews, type PendingReview } from './pending-review';
const source = ts.transpileModule(
  readFileSync(new URL('./PendingReviewTable.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PendingReviewTable.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { PendingReviewTable: (props: { rows: PendingReview[] }) => ReactNode },
  dep: (name: string) => unknown,
) => void;
function render(rows: PendingReview[]) {
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': format,
    './ConfirmDecision': {
      ConfirmDecision: ({ decisionId }: { decisionId: string }) =>
        createElement('button', { 'data-fixture': decisionId }, 'Confirm decision'),
    },
  };
  const out = {} as { PendingReviewTable: (props: { rows: PendingReview[] }) => ReactNode };
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return renderToStaticMarkup(out.PendingReviewTable({ rows }));
}
const id = '00000000-0000-4000-8000-000000000001';
const caseId = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const base = {
  decisionId: id,
  caseId,
  action: 'COMMUNITY_QUARANTINE',
  policyRule: 'synthetic.rule',
  createdAt: '2026-12-26T00:00:00Z',
};
it('complete marker exact owner texts and duration are read-only without any quarantine action', () => {
  const rows = checkedPendingReviews([
    {
      ...base,
      durationSeconds: 604800,
      ownerExplanation: 'Synthetic <owner> explanation',
      ownerRemediation: 'Synthetic remediation',
    },
  ]);
  expect(rows).not.toBeNull();
  const html = render(rows ?? []);
  expect(html).toContain('7 days');
  expect(html).toContain('Synthetic &lt;owner&gt; explanation');
  expect(html).toContain('Synthetic remediation');
  expect(html).toContain('Read-only review. Quarantine confirmation is unavailable.');
  expect(html).not.toContain('Confirm decision');
  expect(html).not.toContain('data-fixture');
});
it('incomplete marker gives disabled state, never partial text; ordinary confirmation same exact decision id', () => {
  const rows = checkedPendingReviews([
    { ...base, durationSeconds: 86400, ownerExplanation: 'Partial synthetic notice' },
    { ...base, decisionId: other, action: 'PERMANENT_BAN' },
  ]);
  const html = render(rows ?? []);
  expect(html).toContain('Incomplete pending quarantine notice. Confirmation is unavailable.');
  expect(html).not.toContain('Partial synthetic notice');
  expect(html).not.toContain('data-fixture="' + id + '"');
  expect(html).toContain('data-fixture="' + other + '"');
  expect(html).toContain('Confirm decision');
});
