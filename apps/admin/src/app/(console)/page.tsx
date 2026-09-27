import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { exactCount, timestamp, humanise, accountStatePill } from '@/lib/format';
import { readCohorts, readMetric, trailingWindow, type Aggregate } from '@/lib/metrics';
import type {
  AccountState,
  CohortView,
  DashboardOverview,
  MetricResponse,
  QueueSummary,
} from '@/lib/types';
import { Panel, NoAccess, Empty, ErrorState, Stat } from './Panel';
import { SeriesChart } from './SeriesChart';

export const metadata: Metadata = { title: 'Overview' };

/**
 * The operations overview.
 *
 * Two independently-permissioned panels: the account figures need `analytics:dashboard:read` (every
 * staff role has it) and the queue depths need `moderation:queue:read` (only the moderation ladder).
 * `apiOrForbidden` is what lets an `ANALYST` see the first and a per-panel notice for the second,
 * rather than a page that fails entirely because one call was refused.
 *
 * <h2>The caveats are rendered, not hidden in a tooltip</h2>
 * The server returns a `caveats` array saying what each figure does and does not measure — that
 * "active" means an authenticated request rather than engagement, and that content and moderation
 * volumes are absent because no rollup worker writes them. Those go on the page. A number on a
 * dashboard acquires authority it has not earned the moment somebody quotes it in a meeting, and the
 * only reliable place to prevent that is next to the number.
 *
 * <h2>The daily metrics are a separate permission and a separate failure mode</h2>
 * DAU/WAU/MAU, interactions and impressions come from `GET /admin/metrics`, which needs
 * `analytics:metric:read:aggregate` (not held by `SUPPORT` or `MODERATOR`) and which refuses any cell
 * computed from fewer than 25 actors with `AGGREGATE_MINIMUM_NOT_MET`. That refusal is rendered as its own
 * state — "not enough data to show safely" — never as an empty chart, because an empty chart reads as
 * zero and the server refuses precisely so that nobody mistakes suppression for a real zero.
 *
 * Every primary metric arrives with its counter-metrics (hide, report, block and notification-disable
 * rates) and the server has no parameter to omit them. They are shown in the same panel, directly under
 * the engagement figures they contradict.
 *
 * <h2>What the overview still cannot show</h2>
 * Posts per day, messages per day and reports per day: `MetricKey` has no such series, and the
 * dashboard's own caveats say content and messaging volumes are unmeasured. The open-case count below is
 * the queue depth summed, which is a live figure rather than a daily one.
 */
const METRIC_WINDOW_DAYS = 30;

const AUDIENCE = [
  { key: 'dau', label: 'Daily active (DAU)' },
  { key: 'wau', label: 'Weekly active (WAU)' },
  { key: 'mau', label: 'Monthly active (MAU)' },
] as const;

const ENGAGEMENT = [
  { key: 'meaningful_interactions', label: 'Meaningful interactions' },
  { key: 'post_impressions', label: 'Post impressions' },
] as const;

const COUNTER_LABELS: Record<string, { label: string; unit: string }> = {
  hide_rate_per_1k: { label: 'Hide rate', unit: 'per 1k impressions' },
  report_rate_per_1k: { label: 'Report rate', unit: 'per 1k impressions' },
  block_rate_per_100_dau: { label: 'Block rate', unit: 'per 100 DAU' },
  notification_disable_rate_per_1k: { label: 'Notification disable rate', unit: 'per 1k received' },
};

export default async function OverviewPage() {
  const range = trailingWindow(METRIC_WINDOW_DAYS);
  const labelled = (metric: { key: string; label: string }) =>
    readMetric(metric.key, range).then((result) => ({ ...metric, result }));
  const [overview, queues, cohorts, audience, engagement] = await Promise.all([
    apiOrForbidden<DashboardOverview>('/api/v1/admin/dashboard'),
    apiOrForbidden<QueueSummary[]>('/api/v1/moderation/queues'),
    readCohorts(range),
    Promise.all(AUDIENCE.map(labelled)),
    Promise.all(ENGAGEMENT.map(labelled)),
  ]);
  // Counter-metrics are attached to every primary response and are identical across them for one
  // window, so the first engagement response that answered supplies them.
  const counters = engagement.find((metric) => metric.result.status === 'ok')?.result;
  const openCases = queues?.reduce((sum, queue) => sum + queue.depth, 0);
  const overdueCases = queues?.reduce((sum, queue) => sum + queue.overdue, 0);

  return (
    <>
      <h1 className="mb-16 text-xl">Overview</h1>

      <Panel
        title="Accounts"
        description={
          overview ? `Computed ${timestamp(overview.computedAt)}` : 'Platform account figures'
        }
      >
        {overview === null ? (
          <NoAccess permission="analytics:dashboard:read" />
        ) : (
          <div className="p-16">
            <div className="grid gap-12 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Total accounts" value={exactCount(overview.totalAccounts)} />
              <Stat
                label="New, 24h"
                value={exactCount(overview.registeredLast24h)}
                hint={`${exactCount(overview.registeredLast7d)} in 7 days`}
              />
              <Stat
                label="Active, 24h"
                value={exactCount(overview.activeLast24h)}
                hint="made a request, not engagement"
              />
              <Stat label="Staff accounts" value={exactCount(overview.staffAccounts)} />
            </div>

            <h3 className="mb-8 mt-24 text-sm font-semibold text-text">By state</h3>
            <ul className="flex flex-wrap gap-8">
              {(Object.keys(overview.accountsByState) as AccountState[])
                // Sorted by count, descending. ACTIVE dominates, so alphabetical order buries the
                // states somebody is actually scanning for.
                .sort((a, b) => overview.accountsByState[b] - overview.accountsByState[a])
                .map((state) => (
                  <li key={state} className="flex items-center gap-8">
                    <span className={accountStatePill(state)}>{humanise(state)}</span>
                    <span className="nx-num text-sm text-text">
                      {exactCount(overview.accountsByState[state])}
                    </span>
                  </li>
                ))}
            </ul>

            {overview.caveats.length > 0 ? (
              <div className="mt-24 rounded-md border border-border bg-surface-sunken p-12">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  What these numbers mean
                </h3>
                <ul className="mt-8 space-y-4 text-xs text-text-muted">
                  {overview.caveats.map((caveat) => (
                    <li key={caveat}>— {caveat}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </Panel>

      <Panel
        title="Audience"
        description={`Daily rollup, last ${METRIC_WINDOW_DAYS} days (UTC). Distinct actors with any strictly-necessary event.`}
      >
        <div className="grid gap-24 p-16 lg:grid-cols-3">
          {audience.map((metric) => (
            <MetricBlock key={metric.key} label={metric.label} result={metric.result} />
          ))}
        </div>
      </Panel>

      <Panel
        title="Engagement, with its counter-metrics"
        description="A rise above that comes with a rise below is not a win. The server always returns both."
      >
        <div className="grid gap-24 p-16 lg:grid-cols-2">
          {engagement.map((metric) => (
            <MetricBlock key={metric.key} label={metric.label} result={metric.result} />
          ))}
        </div>
        {counters?.status === 'ok' && Object.keys(counters.data.counterMetrics).length > 0 ? (
          <div className="grid gap-24 border-t border-border p-16 lg:grid-cols-2">
            {Object.entries(counters.data.counterMetrics).map(([key, points]) => (
              <SeriesChart
                key={key}
                label={COUNTER_LABELS[key]?.label ?? humanise(key)}
                unit={COUNTER_LABELS[key]?.unit}
                points={points}
              />
            ))}
          </div>
        ) : null}
      </Panel>

      <Panel
        title="Retention"
        description={`Signup cohorts in the last ${METRIC_WINDOW_DAYS} days. Cohorts under 25 accounts are withheld by the server.`}
      >
        <CohortTable result={cohorts} />
      </Panel>

      <Panel
        title="Moderation queues"
        description={
          openCases === undefined
            ? 'Depth, and how many have passed their SLA'
            : `${exactCount(openCases)} open case(s) across all queues, ${exactCount(overdueCases)} past SLA`
        }
        action={
          queues !== null ? (
            <Link href="/queues" className="nx-btn-secondary">
              Open queues
            </Link>
          ) : null
        }
      >
        {queues === null ? (
          <NoAccess permission="moderation:queue:read" />
        ) : queues.length === 0 ? (
          <Empty hint="A queue with no open cases does not appear here.">Nothing is queued.</Empty>
        ) : (
          <table className="nx-table">
            <thead>
              <tr>
                <th scope="col">Queue</th>
                <th scope="col">Open</th>
                <th scope="col">Overdue</th>
                <th scope="col">Hourly ceiling</th>
              </tr>
            </thead>
            <tbody>
              {queues
                .slice()
                .sort((a, b) => b.overdue - a.overdue || b.depth - a.depth)
                .map((queue) => (
                  <tr key={queue.queueName}>
                    <td>
                      <Link
                        href={`/queues?queue=${encodeURIComponent(queue.queueName)}`}
                        className="nx-focusable rounded-sm font-medium text-accent-text underline"
                      >
                        {queue.queueName}
                      </Link>
                    </td>
                    <td className="nx-num">{exactCount(queue.depth)}</td>
                    <td>
                      {queue.overdue > 0 ? (
                        <span className="nx-pill-danger">{exactCount(queue.overdue)} overdue</span>
                      ) : (
                        <span className="nx-pill-success">none</span>
                      )}
                    </td>
                    <td className="nx-num">{exactCount(queue.hourlyCeiling)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}

/** One metric's panel cell, in whichever of the four states the server answered. */
function MetricBlock({ label, result }: { label: string; result: Aggregate<MetricResponse> }) {
  switch (result.status) {
    case 'ok':
      return <SeriesChart label={label} points={result.data.series} />;
    case 'forbidden':
      return (
        <div>
          <p className="text-sm font-medium text-text">{label}</p>
          <NoAccess permission="analytics:metric:read:aggregate" />
        </div>
      );
    case 'insufficient':
      return (
        <div className="rounded-md border border-border bg-surface-sunken p-12 text-sm">
          <p className="font-medium text-text">{label}</p>
          <p className="mt-4 text-text-muted">
            Not enough data to show safely. A figure computed from fewer than 25 people could
            identify one of them, so the server refuses it rather than reporting a number — this is
            not zero.
          </p>
        </div>
      );
    case 'error':
      return (
        <div>
          <p className="text-sm font-medium text-text">{label}</p>
          <ErrorState message={result.message} requestId={result.requestId} />
        </div>
      );
  }
}

/**
 * Retention as a cohort × day-offset table.
 *
 * A table rather than a chart: retention is read across a row ("of the people who joined on the 3rd,
 * how many were back on day 7") and down a column ("is day-7 retention improving"), and both readings
 * are what a grid is for.
 */
function CohortTable({ result }: { result: Aggregate<CohortView[]> }) {
  if (result.status === 'forbidden') {
    return <NoAccess permission="analytics:cohort:read:aggregate" />;
  }
  if (result.status === 'error') {
    return <ErrorState message={result.message} requestId={result.requestId} />;
  }
  if (result.status === 'insufficient') {
    return <Empty>{result.message}</Empty>;
  }
  const rows = result.data;
  if (rows.length === 0) {
    return (
      <Empty hint="Either no cohort in the window reached 25 accounts, or the daily rollup has not run. The server does not say which, and neither can this screen.">
        No cohort data to show.
      </Empty>
    );
  }
  const offsets = [...new Set(rows.map((row) => row.dayOffset))].sort((a, b) => a - b);
  const byCohort = new Map<string, { size: number; cells: Map<number, CohortView> }>();
  for (const row of rows) {
    const entry = byCohort.get(row.cohortDate) ?? { size: row.cohortSize, cells: new Map() };
    entry.cells.set(row.dayOffset, row);
    byCohort.set(row.cohortDate, entry);
  }
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
  return (
    <div className="overflow-x-auto">
      <table className="nx-table">
        <caption className="sr-only">Retention by signup cohort and day offset</caption>
        <thead>
          <tr>
            <th scope="col">Cohort (UTC)</th>
            <th scope="col">Size</th>
            {offsets.map((offset) => (
              <th key={offset} scope="col">
                Day {offset}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...byCohort.entries()]
            .sort(([a], [b]) => b.localeCompare(a))
            .map(([date, entry]) => (
              <tr key={date}>
                <th scope="row" className="font-medium">
                  {date}
                </th>
                <td className="nx-num">{exactCount(entry.size)}</td>
                {offsets.map((offset) => {
                  const cell = entry.cells.get(offset);
                  return (
                    <td key={offset} className="nx-num">
                      {cell ? (
                        <span title={`${exactCount(cell.retained)} retained`}>
                          {percent.format(Number(cell.retentionRate))}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
