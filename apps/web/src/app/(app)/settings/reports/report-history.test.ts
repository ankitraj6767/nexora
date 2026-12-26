import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import ts from 'typescript';
import { api } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { absoluteTime } from '@/lib/format';
import { reportReasonLabel } from '@/lib/report-reason-label';
import { loadOwnReportHistory, reportHistoryRows } from './report-history';

vi.mock('@/lib/api', () => ({ api: vi.fn() }));
vi.mock('@/lib/viewer', () => ({ getViewer: vi.fn() }));
const viewer = '11111111-1111-4111-8111-111111111111';
const reportId = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const entry = {
  reportId,
  reason: 'SPAM',
  targetType: 'POST',
  createdAt: '2026-12-25T12:00:00Z',
  withdrawn: false,
  status: 'RECEIVED',
};

beforeEach(() => vi.resetAllMocks());

it('reads only current owner history, strips target and case evidence, and makes no mutation', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce([
      {
        ...entry,
        caseId: other,
        targetId: other,
        detail: 'private fixture evidence',
        severity: 5,
        outcome: 'ACTION',
      },
    ]);
  expect(await loadOwnReportHistory(viewer)).toEqual([entry]);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/reports?limit=50', {
    expectedStatus: 200,
    rejectRedirect: true,
  });
  expect(api).toHaveBeenCalledTimes(2);
});

it('refuses previous account history, and distinguishes unavailable from confirmed empty', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(await loadOwnReportHistory(viewer)).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(new Error('unavailable'));
  expect(await loadOwnReportHistory(viewer)).toBeNull();
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce([]);
  expect(await loadOwnReportHistory(viewer)).toEqual([]);
});

it.each([
  null,
  {},
  [entry, entry],
  [{ ...entry, reportId: 'invalid' }],
  [{ ...entry, createdAt: 'bad' }],
  [{ ...entry, reason: null }],
  [{ ...entry, status: 'PRIVATE_ENFORCEMENT' }],
  [{ ...entry, withdrawn: 'false' }],
])('malformed response is unavailable, not a fake report history: %j', (value) => {
  expect(reportHistoryRows(value)).toBeNull();
});

it('preserves truthful own statuses and withdrawn flags, never an enforcement outcome', () => {
  expect(
    reportHistoryRows([
      { ...entry, status: 'UNDER_REVIEW' },
      { ...entry, reportId: other, withdrawn: true, status: 'REVIEWED' },
    ]),
  ).toEqual([
    { ...entry, status: 'UNDER_REVIEW' },
    { ...entry, reportId: other, withdrawn: true, status: 'REVIEWED' },
  ]);
});

function actualPage() {
  type Page = typeof import('./page').default;
  const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
    '@/lib/viewer': { getViewer },
    '@/lib/format': { absoluteTime },
    '@/lib/report-reason-label': { reportReasonLabel },
    './report-history': { loadOwnReportHistory },
    './ReportHistoryOwnerScope': {
      ReportHistoryOwnerScope: ({ children }: { children: ReactNode }) => children,
    },
  };
  const exports = {} as { default: Page };
  const load = compileFunction(source, ['exports', 'require']) as (
    target: typeof exports,
    require: (name: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected own report page dependency ' + key);
    return deps[key];
  });
  return exports.default;
}

it('actual history page presents only safe reporter reason and status, not target/case details', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({
    kind: 'signed-in',
    me: { userId: viewer, isSelf: true },
  });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce([
      {
        ...entry,
        detail: 'PRIVATE REPORT EVIDENCE',
        targetId: other,
        caseId: other,
        outcome: 'PRIVATE ENFORCEMENT',
      },
    ]);
  const html = renderToStaticMarkup(await actualPage()());
  expect(html).toContain('report.reasons.SPAM');
  expect(html).toContain('reportHistory.received');
  expect(html).not.toContain('PRIVATE REPORT EVIDENCE');
  expect(html).not.toContain('PRIVATE ENFORCEMENT');
  expect(html).not.toContain(other);
  expect(html).not.toContain('reportHistory.empty');
});

it('actual history page refuses unknown owner and does not fabricate empty reports', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'anonymous' });
  const html = renderToStaticMarkup(await actualPage()());
  expect(html).toContain('reportHistory.loadError');
  expect(html).not.toContain('reportHistory.empty');
  expect(api).not.toHaveBeenCalled();
});

it('actual client owner guard hides prior report history forever for a retired shell visit', () => {
  const source = ts.transpileModule(
    readFileSync(new URL('./ReportHistoryOwnerScope.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    },
  ).outputText;
  let current = viewer;
  const retired = { current: false };
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: { useRef: () => retired },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => current },
  };
  const exports = {} as typeof import('./ReportHistoryOwnerScope');
  const load = compileFunction(source, ['exports', 'require']) as (
    target: typeof exports,
    require: (name: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected report scope dependency ' + key);
    return deps[key];
  });
  const render = () =>
    renderToStaticMarkup(
      exports.ReportHistoryOwnerScope({
        viewerId: viewer,
        children: jsx('p', { children: 'PRIVATE REPORT FIXTURE' }),
      }),
    );
  expect(render()).toContain('PRIVATE REPORT FIXTURE');
  current = other;
  expect(render()).not.toContain('PRIVATE REPORT FIXTURE');
  expect(render()).toContain('reportHistory.loadError');
  current = viewer;
  expect(render()).not.toContain('PRIVATE REPORT FIXTURE');
});

it('actual history presents canonical comment, message, story and community kinds as their own entries', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({
    kind: 'signed-in',
    me: { userId: viewer, isSelf: true },
  });
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce([
      { ...entry, targetType: 'COMMENT' },
      { ...entry, reportId: other, targetType: 'MESSAGE' },
      { ...entry, reportId: '44444444-4444-4444-8444-444444444444', targetType: 'STORY' },
      { ...entry, reportId: '55555555-5555-4555-8555-555555555555', targetType: 'COMMUNITY' },
    ]);
  const html = renderToStaticMarkup(await actualPage()());
  expect(html).toContain('reportHistory.comment');
  expect(html).toContain('reportHistory.message');
  expect(html).toContain('reportHistory.story');
  expect(html).toContain('reportHistory.community');
  expect(html).not.toContain('reportHistory.otherTarget');
});
