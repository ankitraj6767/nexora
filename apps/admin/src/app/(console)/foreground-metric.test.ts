import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import type { Aggregate } from '@/lib/metrics';
import type { CohortView, DashboardSeries } from '@/lib/types';
import { checkedQueueTotals } from './queues/queue-read';
import { checkedOverview, checkedIncidents } from './overview-read';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Page = typeof import('./page').default;
type ReadFixture =
  | { status: 'ok'; raw: unknown }
  | { status: 'forbidden' }
  | { status: 'error'; message: string };
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  require: (name: string) => unknown,
) => void;
async function render(
  foreground: Aggregate<DashboardSeries>,
  queue:
    | { status: 'ok'; raw: unknown }
    | { status: 'forbidden' }
    | { status: 'error'; message: string } = { status: 'forbidden' },
  cohorts: Aggregate<CohortView[]> = { status: 'forbidden' },
  d30: Aggregate<DashboardSeries> = { status: 'forbidden' },
  overview: ReadFixture = { status: 'forbidden' },
  incidents: ReadFixture = { status: 'forbidden' },
) {
  const readQueueSection = vi.fn((_path: string, parse: typeof checkedQueueTotals) => {
    if (queue.status !== 'ok') return Promise.resolve(queue);
    const data = parse(queue.raw);
    return Promise.resolve(
      data === null
        ? { status: 'error', message: 'Unconfirmed queue read' }
        : { status: 'ok', data },
    );
  });

  const readOverviewSection = vi.fn((path: string, parse: (raw: unknown) => unknown) => {
    const fixture = path === '/api/v1/admin/dashboard' ? overview : incidents;
    if (fixture.status !== 'ok') return Promise.resolve(fixture);
    const data = parse(fixture.raw);
    return Promise.resolve(
      data === null
        ? { status: 'error', message: 'Unconfirmed overview read' }
        : { status: 'ok', data },
    );
  });
  const readDashboardSeries = vi.fn((key: string) =>
    Promise.resolve(
      key === 'time_spent_minutes_per_actor'
        ? foreground
        : key === 'retention_d30'
          ? d30
          : { status: 'forbidden' },
    ),
  );
  const readCohorts = vi.fn().mockResolvedValue(cohorts);
  const readMetric = vi.fn().mockResolvedValue({ status: 'forbidden' });
  const trailingWindow = vi.fn((days: number) => ({
    from: days === 60 ? '2026-11-01' : '2026-12-01',
    to: '2026-12-30',
  }));
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/api': { apiOrForbidden: vi.fn().mockResolvedValue(null) },
    '@/lib/read': { read: vi.fn().mockResolvedValue({ status: 'forbidden' }) },
    '@/lib/format': format,
    './queues/queue-read': { checkedQueueTotals, readQueueSection },
    './overview-read': { checkedOverview, checkedIncidents, readOverviewSection },
    '@/lib/metrics': {
      readDashboardSeries,
      readMetric,
      readCohorts,
      trailingWindow,
    },
    './Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
      NoAccess: () => createElement('p', null, 'Denied fixture'),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ErrorState: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      ReadFailure: ({
        result,
        permission,
      }: {
        result: { status: string; message?: string };
        permission: string;
      }) =>
        createElement(
          'p',
          null,
          result.status === 'forbidden'
            ? 'Denied fixture: ' + permission
            : (result.message ?? 'Unavailable fixture'),
        ),
      Stat: ({ label, value, hint }: { label: string; value: string; hint?: string }) =>
        createElement('p', { 'data-stat': label }, value, ' ', hint),
    },
    './SeriesChart': {
      SeriesChart: ({
        label,
        unit,
        points,
      }: {
        label: string;
        unit: string;
        points: { value: number; sampleSize?: number }[];
      }) => createElement('p', { 'data-chart': label }, unit, ': ', JSON.stringify(points)),
    },
  };
  const out = {} as { default: Page };
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    readDashboardSeries,
    readQueueSection,
    readOverviewSection,
    readCohorts,
    readMetric,
    html: renderToStaticMarkup(await out.default()),
  };
}
it('actual time metric key unchanged, chart denominator and measured sample truthful', async () => {
  const actual: DashboardSeries = {
    metric: 'time_spent_minutes_per_actor',
    source: 'analytics_daily_metric',
    from: '2026-11-27',
    to: '2026-12-26',
    points: [{ date: '2026-12-26', value: 8.5, sampleSize: 25 }],
    withheldDays: 0,
    caveats: [],
  };
  const { html, readDashboardSeries } = await render({
    status: 'ok',
    data: actual,
  });
  expect(readDashboardSeries).toHaveBeenCalledWith('time_spent_minutes_per_actor', 30);
  expect(html).toContain('data-chart="Reported foreground time"');
  expect(html).toContain('minutes per contributing account');
  expect(html).toContain('8.5');
  expect(html).toContain('consented, focused and visible web segments');
  expect(html).toContain('other clients, hidden time and missing end events are not measured');
  expect(html).toContain('Overlapping tabs or devices may count more than once');
  expect(html).toContain('This is not total time spent.');
  expect(html).not.toContain('data-chart="Time spent"');
});
it('insufficient/no valid sample retains actual suppression and no zero chart', async () => {
  const { html } = await render({ status: 'insufficient', message: 'Synthetic insufficient' });
  expect(html).toContain('Reported foreground time');
  expect(html).toContain(
    'No valid reporting sample is not a measured zero; insufficient data is withheld.',
  );
  expect(html).toContain('Not enough data to show safely');
  expect(html).not.toContain('data-chart="Reported foreground time"');
});

const noMetric = { status: 'forbidden' } as const;
const sampleQueue = { queueName: 'SEV_HIGH', depth: 3, overdue: 1, hourlyCeiling: 12 };
it('labels exact native validated queue counts as available to the current reviewer', async () => {
  const { html, readQueueSection } = await render(noMetric, { status: 'ok', raw: [sampleQueue] });
  expect(readQueueSection).toHaveBeenCalledWith('/api/v1/moderation/queues', checkedQueueTotals);
  expect(html).toContain('3 open case(s) available to you, 1 past SLA. Not a platform total.');
  expect(html).toContain('SEV_HIGH');
  expect(html).not.toContain('across all queues');
});
it('shows a genuine zero with explicit reviewer scope and no invented global total', async () => {
  const { html } = await render(noMetric, { status: 'ok', raw: [] });
  expect(html).toContain('0 open case(s) available to you, 0 past SLA. Not a platform total.');
  expect(html).toContain('No open cases available to you.');
});
it.each([
  [{ status: 'forbidden' }, 'Denied fixture: moderation:queue:read'],
  [{ status: 'error', message: 'Synthetic queue outage' }, 'Synthetic queue outage'],
  [{ status: 'ok', raw: [{ ...sampleQueue, overdue: 4 }] }, 'Unconfirmed queue read'],
  [
    {
      status: 'ok',
      raw: [sampleQueue, { ...sampleQueue, queueName: 'SEV_LOW', depth: Number.MAX_SAFE_INTEGER }],
    },
    'Unconfirmed queue read',
  ],
] as const)(
  'preserves independent queue failure without presenting zero',
  async (queue, expected) => {
    const { html } = await render(noMetric, queue);
    expect(html).toContain(expected);
    expect(html).toContain('Daily trends');
    expect(html).not.toContain('0 open case(s)');
    expect(html).not.toContain('No open cases available to you.');
  },
);

it('does not promise bounded probabilities or infer an observed denominator from the native ratio', async () => {
  const { html } = await render(noMetric);
  expect(html).toContain('Recorded counts can differ, so a ratio can exceed 1.');
  expect(html).toContain('A zero can also mean the denominator was zero that day.');
  expect(html).not.toContain('Ratios from 0 to 1');
});

it('uses a mature 60 UTC signup-day retention window without widening other 30-day aggregates', async () => {
  const cohort: CohortView = {
    cohortDate: '2026-11-10',
    dayOffset: 30,
    cohortSize: 32,
    retained: 16,
    retentionRate: 0.5,
  };
  const d30: DashboardSeries = {
    metric: 'retention_d30',
    source: 'analytics_cohort',
    from: '2026-11-01',
    to: '2026-12-30',
    points: [{ date: cohort.cohortDate, value: 0.5, sampleSize: 32 }],
    withheldDays: 1,
    caveats: ['Native synthetic mature date'],
  };
  const { html, readCohorts, readDashboardSeries, readMetric } = await render(
    noMetric,
    { status: 'forbidden' },
    { status: 'ok', data: [cohort] },
    { status: 'ok', data: d30 },
  );
  expect(readCohorts).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-12-30' });
  expect(readDashboardSeries).toHaveBeenCalledWith('retention_d1', 60);
  expect(readDashboardSeries).toHaveBeenCalledWith('retention_d7', 60);
  expect(readDashboardSeries).toHaveBeenCalledWith('retention_d30', 60);
  expect(readDashboardSeries).toHaveBeenCalledWith('dau', 30);
  expect(readMetric).toHaveBeenCalledWith('dau', { from: '2026-12-01', to: '2026-12-30' });
  expect(html).toContain('Last 60 UTC signup days.');
  expect(html).toContain('the newest signups cannot yet have D30 retention');
  expect(html).toContain('data-chart="Day-30 retention"');
  expect(html).toContain('1 day(s) withheld');
  expect(html).toContain('Signup cohorts in the last 60 UTC days.');
  expect(html).toContain('Day 30');
  expect(html).toContain('50%');
});
it('keeps native denied cohort permissions and does not speculatively read retention series', async () => {
  const { readDashboardSeries, readCohorts, html } = await render(noMetric);
  expect(readCohorts).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-12-30' });
  expect(readDashboardSeries).not.toHaveBeenCalledWith('retention_d30', 60);
  expect(html).not.toContain('data-chart="Day-30 retention"');
  expect(html).toContain('analytics:cohort:read:aggregate');
});

const confirmedAccount = {
  computedAt: '2026-12-30T12:00:00.123Z',
  totalAccounts: 1,
  accountsByState: {
    PENDING_VERIFICATION: 0,
    ACTIVE: 1,
    DEACTIVATED: 0,
    SUSPENDED: 0,
    BANNED: 0,
    DELETION_PENDING: 0,
    DELETED: 0,
  },
  registeredLast24h: 0,
  registeredLast7d: 1,
  activeLast24h: 0,
  activeLast7d: 1,
  activeLast30d: 1,
  staffAccounts: 0,
  metricSources: Object.fromEntries(
    [
      'totalAccounts',
      'accountsByState',
      'registeredLast24h',
      'registeredLast7d',
      'activeLast24h',
      'activeLast7d',
      'activeLast30d',
      'staffAccounts',
    ].map((key) => [key, 'LIVE']),
  ),
  caveats: ['Native live figures', 'Authenticated requests not engagement', 'Native volumes'],
};
const confirmedIncidents = {
  open: 0,
  mitigated: 0,
  bySeverity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 },
};
it('keeps authoritative global platform Account and Incident counts independently, including native zeros', async () => {
  const { html, readOverviewSection } = await render(
    noMetric,
    { status: 'forbidden' },
    noMetric,
    noMetric,
    { status: 'ok', raw: confirmedAccount },
    { status: 'ok', raw: confirmedIncidents },
  );
  expect(readOverviewSection).toHaveBeenCalledWith('/api/v1/admin/dashboard', checkedOverview);
  expect(readOverviewSection).toHaveBeenCalledWith(
    '/api/v1/admin/incidents/summary',
    checkedIncidents,
  );
  expect(html).toContain('data-stat="Total accounts">1');
  expect(html).toContain('computed live');
  expect(html).toContain('data-stat="Open">0');
  expect(html).toContain('Native live figures');
});
it('malformed Accounts cannot remove confirmed Incidents or show fabricated zero, and vice versa', async () => {
  const badAccounts = await render(
    noMetric,
    { status: 'forbidden' },
    noMetric,
    noMetric,
    { status: 'ok', raw: { ...confirmedAccount, totalAccounts: 2 } },
    { status: 'ok', raw: confirmedIncidents },
  );
  expect(badAccounts.html).toContain('Unconfirmed overview read');
  expect(badAccounts.html).not.toContain('data-stat="Total accounts"');
  expect(badAccounts.html).toContain('data-stat="Open">0');
  const badIncidents = await render(
    noMetric,
    { status: 'forbidden' },
    noMetric,
    noMetric,
    { status: 'ok', raw: confirmedAccount },
    { status: 'error', message: 'Synthetic incident outage' },
  );
  expect(badIncidents.html).toContain('data-stat="Total accounts">1');
  expect(badIncidents.html).toContain('Synthetic incident outage');
  expect(badIncidents.html).not.toContain('data-stat="Open"');
  expect(badIncidents.html).toContain('Daily trends');
});
