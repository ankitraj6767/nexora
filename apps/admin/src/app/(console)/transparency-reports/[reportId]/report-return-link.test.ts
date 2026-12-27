import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import type { ReactElement } from 'react';
import type { TransparencyReport } from '@/lib/types';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, test } from 'vitest';

type Element = ReactElement<{ children?: unknown; href?: string }>;
type Outcome =
  | { status: 'ok'; data: typeof report }
  | { status: 'forbidden' }
  | { status: 'not-found' }
  | { status: 'error'; message: string };
type Page = (props: { params: Promise<{ reportId: string }> }) => Promise<Element>;

const report: TransparencyReport = {
  id: 'd936097d-4cb9-4f0b-93be-c88d355641f2',
  status: 'DRAFT',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  generatedAt: '2026-12-01T00:00:00Z',
  generatedBy: '00000000-0000-4000-8000-000000000001',
  suppressionThreshold: 10,
  publishedAt: null,
  body: {
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    suppressionThreshold: 10,
    reports: { total: '<10', breakdown: {} },
    cases: { total: '<10', breakdown: {} },
    decisions: { total: '<10', byAction: {}, byReason: {}, reversed: '<10' },
    appeals: { filed: '<10', decided: '<10', overturned: '<10', byOutcome: {} },
    timeToDecision: { decidedCases: '<10', medianSeconds: null },
    geoRestrictions: { total: '<10', fromLegalNotices: '<10' },
  },
};
const reportPage = { params: Promise.resolve({ reportId: report.id }) };
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
);

function fixture(outcome: Outcome) {
  const reads: string[] = [];
  function AppRouterLink() {
    return null;
  }
  function PublishReport() {
    return null;
  }
  function ReadFailure() {
    return null;
  }
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': jsx,
    'next/link': { default: AppRouterLink },
    'next/navigation': {
      notFound: () => {
        throw new Error('synthetic not found');
      },
    },
    '@/lib/format': { shortId: (s: string) => s, timestamp: (s: string) => s },
    './detail-read': {
      readSelectedReport: (id: string) => {
        reads.push(id);
        return Promise.resolve(outcome);
      },
    },
    '../../Panel': { Panel: 'section', ReadFailure },
    '../PublishReport': { PublishReport },
    '../ReportBody': { ReportBody: 'section' },
    '../display': {
      periodText: (start: string, end: string) => `${start} → ${end}`,
      reportStatusLabel: (s: string) => s,
      reportStatusPill: () => 'fixture-class',
    },
  };
  const exports = {} as { default: Page };
  const runComponent = compileFunction(outputText, ['require', 'exports']) as (
    require: (key: string) => unknown,
    target: typeof exports,
  ) => void;
  runComponent((key) => {
    expect(key in dependencies).toBe(true);
    return dependencies[key];
  }, exports);
  return { page: exports.default, reads, PublishReport, ReadFailure };
}

function nodes(markup: unknown): Element[] {
  if (Array.isArray(markup)) return markup.flatMap(nodes);
  if (!markup || typeof markup !== 'object' || !('type' in markup) || !('props' in markup))
    return [];
  const element = markup as Element;
  return [element, ...nodes(element.props.children)];
}

test('the authorized report returns to its existing list with one native same-origin anchor', async () => {
  const f = fixture({ status: 'ok', data: report });
  const elements = nodes(await f.page(reportPage));
  const matching = elements.filter((e) => e.props.children === 'All reports');
  expect(matching).toHaveLength(1);
  const link = matching[0];
  if (!link) throw new Error('missing return navigation');
  expect(link.type).toBe('a');
  expect(renderToStaticMarkup(link)).toBe(
    '<a href="/transparency-reports" class="nx-btn-ghost ml-auto">All reports</a>',
  );
  expect(f.reads).toEqual([report.id]);
  expect(elements.some((e) => e.type === f.PublishReport)).toBe(true);
});

test('the unmodified report scope still withholds protected navigation and publish on a refused read', async () => {
  const denied = fixture({ status: 'forbidden' });
  const elements = nodes(await denied.page(reportPage));
  expect(elements.some((e) => e.type === denied.ReadFailure)).toBe(true);
  expect(elements.some((e) => e.type === denied.PublishReport)).toBe(false);
  expect(elements.some((e) => e.props.children === 'All reports')).toBe(false);
  expect(denied.reads).toEqual([report.id]);
});

test('published detail retains the return and not the existing draft publish control', async () => {
  const f = fixture({
    status: 'ok',
    data: {
      ...report,
      status: 'PUBLISHED',
      publishedAt: report.generatedAt,
      publishedBy: report.generatedBy,
    },
  });
  const elements = nodes(await f.page(reportPage));
  expect(elements.filter((e) => e.props.children === 'All reports')).toHaveLength(1);
  expect(elements.some((e) => e.type === f.PublishReport)).toBe(false);
});

test('a missing exact report still takes the existing not-found path', async () => {
  const f = fixture({ status: 'not-found' });
  await expect(f.page(reportPage)).rejects.toThrow('synthetic not found');
  expect(f.reads).toEqual([report.id]);
});

test('unconfirmed selected snapshot does not mount public controls or body', async () => {
  const f = fixture({ status: 'error', message: 'unconfirmed' });
  const elements = nodes(await f.page(reportPage));
  expect(elements.some((e) => e.type === f.ReadFailure)).toBe(true);
  expect(elements.some((e) => e.type === f.PublishReport)).toBe(false);
  expect(elements.some((e) => e.props.children === 'All reports')).toBe(false);
  expect(f.reads).toEqual([report.id]);
});
