import type { Metadata } from 'next';
import Link from 'next/link';
import { exactCount, timestamp, humanise, accountStatePill } from '@/lib/format';
import {
  readCohorts,
  readDashboardSeries,
  readMetric,
  trailingWindow,
  type Aggregate,
} from '@/lib/metrics';
import type {
  AccountState,
  CohortView,
  DashboardOverview,
  DashboardSeries,
  DashboardSeriesMetric,
  IncidentSeverity,
  MetricPoint,
  MetricResponse,
  MetricSource,
} from '@/lib/types';
import { Panel, NoAccess, Empty, ErrorState, ReadFailure, Stat } from './Panel';
import { SeriesChart } from './SeriesChart';
import { checkedQueueTotals, readQueueSection } from './queues/queue-read';
import { checkedIncidents, checkedOverview, readOverviewSection } from './overview-read';

export const metadata: Metadata = { title: 'Overview' };

/**
 * The operations overview.
 *
 * Two independently-permissioned panels: the account figures need `analytics:dashboard:read` (every
 * staff role has it) and the queue depths need `moderation:queue:read` (only the moderation ladder).
 * Independent exact native reads let an `ANALYST` see the first and a per-panel notice for the second,
 * rather than a page that fails entirely because one call was refused.
 *
 * <h2>The caveats are rendered, not hidden in a tooltip</h2>
 * The server returns a `caveats` array saying what each figure does and does not measure — that
 * "active" means an authenticated request rather than engagement, and whether the account figures came
 * from the account-state rollup or were computed live (and why). Those go on the page. A number on a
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
 * <h2>Content and messaging volume</h2>
 * Posts, comments, short videos, messages, follows, friendships, reports and moderation decisions per day
 * are dashboard series counted by the owning modules from their own tables — counts only, never content,
 * and complete whatever anybody's analytics consent. The per-active-account ratios divide by DAU and so
 * carry the same 25-account refusal as DAU. The queue depth below is live and scoped to cases available
 * to this reviewer, not a platform total; open incidents come from the incident log (`admin:incident:read`).
 */
const METRIC_WINDOW_DAYS = 30;
// Retention is indexed by signup date; a 30-day window cannot contain a completed D30.
const RETENTION_WINDOW_DAYS = 60;

const AUDIENCE = [
  { key: 'dau', label: 'Daily active (DAU)' },
  { key: 'wau', label: 'Weekly active (WAU)' },
  { key: 'mau', label: 'Monthly active (MAU)' },
] as const;

const ENGAGEMENT = [
  { key: 'meaningful_interactions', label: 'Meaningful interactions' },
  { key: 'meaningful_interactions_per_dau', label: 'Meaningful interactions per DAU' },
  { key: 'post_impressions', label: 'Post impressions' },
] as const;

/**
 * Funnel health. Each is a ratio from 0 to 1 (`DailyMetricsWorker` multiplies by one), and zero when the
 * denominator was zero — so a zero here can mean "nobody opened the composer", which the label says.
 */
const HEALTH = [
  {
    key: 'post_success_rate',
    label: 'Post success rate',
    unit: 'posts created ÷ composers opened',
  },
  {
    key: 'upload_success_rate',
    label: 'Upload success rate',
    unit: 'uploads completed ÷ started',
  },
] as const;

/** Dimensioned by notification category, with no `"all"` total — a blended CTR would be meaningless. */
const NOTIFICATION_CTR = 'notification_ctr';

/** How `metricSources` reads beside a figure. Subtle on purpose: it qualifies the number, not the page. */
const SOURCE_LABELS: Record<MetricSource, string> = {
  LIVE: 'computed live',
  ROLLUP: 'from the daily rollup',
};

/**
 * A figure's hint with its source appended, when the server reported one (`metricSources`, keyed by the
 * `DashboardOverview` field name). An older API omits the map, and then nothing is claimed.
 */
function sourced(overview: DashboardOverview, field: string, hint?: string): string | undefined {
  const source = overview.metricSources?.[field];
  const label = source ? SOURCE_LABELS[source] : undefined;
  return [hint, label].filter(Boolean).join(' · ') || undefined;
}

/**
 * Daily trends from `GET /admin/dashboard/series`, which needs only `analytics:dashboard:read` — so these
 * render for the roles that cannot read `/admin/metrics`. Metric names are the server's
 * `AdminDashboardSeriesService.SeriesMetric` keys; anything else is a `400 UNKNOWN_METRIC`.
 */
const TRENDS: readonly { key: DashboardSeriesMetric; label: string; unit?: string }[] = [
  { key: 'dau', label: 'Daily active (DAU)' },
  { key: 'wau', label: 'Weekly active (WAU)' },
  { key: 'mau', label: 'Monthly active (MAU)' },
  { key: 'dau_mau_ratio', label: 'DAU ÷ MAU', unit: 'share of the month’s audience (0–1)' },
  { key: 'new_registrations', label: 'New registrations', unit: 'accounts' },
  { key: 'report_rate_per_1k', label: 'Report rate', unit: 'per 1k impressions' },
];
type TrendMetric = { key: DashboardSeriesMetric; label: string; unit?: string };

/**
 * The rest of `SeriesMetric`, grouped by what they are read for. All need only `analytics:dashboard:read`.
 * Each group renders its own caveats, because the server's are metric-specific (activation is by
 * registration cohort; composition is by `feed_impression.sources[]`; time and watch minutes are context,
 * never goals).
 */
const TREND_GROUPS: readonly {
  title: string;
  description: string;
  metrics: readonly TrendMetric[];
}[] = [
  {
    title: 'Activation and feed engagement',
    description:
      'Activation is plotted by registration date and lags by a week; feed CTR is opens per impression.',
    metrics: [
      { key: 'activation_rate', label: 'Activation rate', unit: 'share of the cohort (0–1)' },
      { key: 'feed_ctr', label: 'Feed click-through', unit: 'opens per impression (0–1)' },
    ],
  },
  {
    title: 'Feed composition',
    description:
      'Share of served feed items by source, 0 to 1. The followed share (follow + friend) is the one with a 70% floor.',
    metrics: [
      {
        key: 'feed_composition_followed_share',
        label: 'Followed (follow + friend)',
        unit: 'share of items',
      },
      { key: 'feed_composition_follow_share', label: 'Follow', unit: 'share of items' },
      { key: 'feed_composition_friend_share', label: 'Friend', unit: 'share of items' },
      { key: 'feed_composition_community_share', label: 'Community', unit: 'share of items' },
      { key: 'feed_composition_page_share', label: 'Page', unit: 'share of items' },
      {
        key: 'feed_composition_recommendation_share',
        label: 'Recommendation',
        unit: 'share of items',
      },
    ],
  },
  {
    title: 'Content and messaging volume',
    description:
      'Daily counts from the owning tables — counts only, never content. Per-active-account ratios divide by DAU and are withheld on days under 25 active accounts.',
    metrics: [
      { key: 'posts_created', label: 'Posts', unit: 'per day' },
      { key: 'comments_created', label: 'Comments', unit: 'per day' },
      { key: 'short_videos_created', label: 'Short videos', unit: 'per day' },
      { key: 'messages_sent', label: 'Messages sent', unit: 'per day' },
      { key: 'follows_created', label: 'New follows', unit: 'per day' },
      { key: 'friendships_created', label: 'New friendships', unit: 'per day' },
      { key: 'reports_filed', label: 'Reports filed', unit: 'per day' },
      { key: 'moderation_decisions', label: 'Moderation decisions', unit: 'per day' },
      { key: 'posts_per_dau', label: 'Posts per active account', unit: 'posts ÷ DAU' },
      { key: 'comments_per_dau', label: 'Comments per active account', unit: 'comments ÷ DAU' },
      { key: 'messages_per_dau', label: 'Messages per active account', unit: 'messages ÷ DAU' },
    ],
  },
  {
    title: 'Time and watch minutes',
    description:
      'Context, never a goal: read these beside the hide, report and block rates, never alone. Reported foreground time covers only consented, focused and visible web segments that report a valid duration; other clients, hidden time and missing end events are not measured. Overlapping tabs or devices may count more than once. This is not total time spent. No valid reporting sample is not a measured zero; insufficient data is withheld.',
    metrics: [
      {
        key: 'time_spent_minutes_per_actor',
        label: 'Reported foreground time',
        unit: 'minutes per contributing account',
      },
      {
        key: 'weighted_video_watch_minutes_per_viewer',
        label: 'Weighted video watch time',
        unit: 'minutes per viewer',
      },
    ],
  },
];

/** Retention series additionally need this; the server answers `403` per metric without it. */
const RETENTION_PERMISSION = 'analytics:cohort:read:aggregate';
const RETENTION: readonly { key: DashboardSeriesMetric; label: string; unit?: string }[] = [
  { key: 'retention_d1', label: 'Day-1 retention', unit: 'share retained (0–1)' },
  { key: 'retention_d7', label: 'Day-7 retention', unit: 'share retained (0–1)' },
  { key: 'retention_d30', label: 'Day-30 retention', unit: 'share retained (0–1)' },
];
const COUNTER_LABELS: Record<string, { label: string; unit: string }> = {
  hide_rate_per_1k: { label: 'Hide rate', unit: 'per 1k impressions' },
  report_rate_per_1k: { label: 'Report rate', unit: 'per 1k impressions' },
  block_rate_per_100_dau: { label: 'Block rate', unit: 'per 100 DAU' },
  notification_disable_rate_per_1k: { label: 'Notification disable rate', unit: 'per 1k received' },
};

export default async function OverviewPage() {
  const range = trailingWindow(METRIC_WINDOW_DAYS);
  const labelled = <M extends { key: string; label: string }>(metric: M) =>
    readMetric(metric.key, range).then((result) => ({ ...metric, result }));
  const trend = <M extends { key: DashboardSeriesMetric }>(metric: M) =>
    readDashboardSeries(metric.key, METRIC_WINDOW_DAYS).then((result) => ({ ...metric, result }));
  // `/admin/cohorts` needs the same permission as the retention series. When it has already been refused,
  // the viewer clearly lacks it, so the three retention reads are skipped rather than sent to be refused.
  const cohortsRead = readCohorts(trailingWindow(RETENTION_WINDOW_DAYS));
  const retentionRead = cohortsRead.then((result) =>
    result.status === 'forbidden'
      ? null
      : Promise.all(
          RETENTION.map((metric) =>
            readDashboardSeries(metric.key, RETENTION_WINDOW_DAYS).then((result) => ({
              ...metric,
              result,
            })),
          ),
        ),
  );
  const [
    overviewRead,
    queues,
    cohorts,
    audience,
    engagement,
    health,
    ctr,
    trends,
    retention,
    groups,
    incidents,
  ] = await Promise.all([
    readOverviewSection('/api/v1/admin/dashboard', checkedOverview),
    readQueueSection('/api/v1/moderation/queues', checkedQueueTotals),
    cohortsRead,
    Promise.all(AUDIENCE.map(labelled)),
    Promise.all(ENGAGEMENT.map(labelled)),
    Promise.all(HEALTH.map(labelled)),
    readMetric(NOTIFICATION_CTR, range),
    Promise.all(TRENDS.map(trend)),
    retentionRead,
    Promise.all(
      TREND_GROUPS.map((group) =>
        Promise.all(group.metrics.map(trend)).then((metrics) => ({ ...group, metrics })),
      ),
    ),
    readOverviewSection('/api/v1/admin/incidents/summary', checkedIncidents),
  ]);
  // The same caveat arrives on every series from one source, so they are collected and shown once.
  const trendCaveats = [
    ...new Set(
      [...trends, ...(retention ?? [])].flatMap((metric) =>
        metric.result.status === 'ok' ? metric.result.data.caveats : [],
      ),
    ),
  ];
  // Each group shows only what the shared list above does not already say.
  const groupCaveats = (metrics: { result: Aggregate<DashboardSeries> }[]) => [
    ...new Set(
      metrics
        .flatMap((metric) => (metric.result.status === 'ok' ? metric.result.data.caveats : []))
        .filter((caveat) => !trendCaveats.includes(caveat)),
    ),
  ];
  // Counter-metrics are attached to every primary response and are identical across them for one
  // window, so the first engagement response that answered supplies them.
  const counters = engagement.find((metric) => metric.result.status === 'ok')?.result;

  return (
    <>
      <h1 className="mb-16 text-xl">Overview</h1>

      <Panel
        title="Accounts"
        description={
          overviewRead.status === 'ok'
            ? `Computed ${timestamp(overviewRead.data.computedAt)}`
            : 'Platform account figures'
        }
      >
        {overviewRead.status !== 'ok' ? (
          <ReadFailure result={overviewRead} permission="analytics:dashboard:read" />
        ) : (
          <div className="p-16">
            <div className="grid gap-12 sm:grid-cols-2 lg:grid-cols-4">
              <Stat
                label="Total accounts"
                value={exactCount(overviewRead.data.totalAccounts)}
                hint={sourced(overviewRead.data, 'totalAccounts')}
              />
              <Stat
                label="New, 24h"
                value={exactCount(overviewRead.data.registeredLast24h)}
                hint={sourced(
                  overviewRead.data,
                  'registeredLast24h',
                  `${exactCount(overviewRead.data.registeredLast7d)} in 7 days`,
                )}
              />
              <Stat
                label="Active, 24h"
                value={exactCount(overviewRead.data.activeLast24h)}
                hint={sourced(overviewRead.data, 'activeLast24h', 'made a request, not engagement')}
              />
              <Stat
                label="Staff accounts"
                value={exactCount(overviewRead.data.staffAccounts)}
                hint={sourced(overviewRead.data, 'staffAccounts')}
              />
              <Stat
                label="Active, 7 days"
                value={exactCount(overviewRead.data.activeLast7d)}
                hint={sourced(overviewRead.data, 'activeLast7d', 'made a request, not engagement')}
              />
              <Stat
                label="Active, 30 days"
                value={exactCount(overviewRead.data.activeLast30d)}
                hint={sourced(overviewRead.data, 'activeLast30d', 'made a request, not engagement')}
              />
              <Stat
                label="New, 7 days"
                value={exactCount(overviewRead.data.registeredLast7d)}
                hint={sourced(overviewRead.data, 'registeredLast7d')}
              />
            </div>

            <h3 className="mb-8 mt-24 text-sm font-semibold text-text">
              By state
              {overviewRead.data.metricSources?.accountsByState ? (
                <span className="ml-8 text-xs font-normal text-text-subtle">
                  {SOURCE_LABELS[overviewRead.data.metricSources.accountsByState]}
                </span>
              ) : null}
            </h3>
            <ul className="flex flex-wrap gap-8">
              {(Object.keys(overviewRead.data.accountsByState) as AccountState[])
                // Sorted by count, descending. ACTIVE dominates, so alphabetical order buries the
                // states somebody is actually scanning for.
                .sort(
                  (a, b) =>
                    overviewRead.data.accountsByState[b] - overviewRead.data.accountsByState[a],
                )
                .map((state) => (
                  <li key={state} className="flex items-center gap-8">
                    <span className={accountStatePill(state)}>{humanise(state)}</span>
                    <span className="nx-num text-sm text-text">
                      {exactCount(overviewRead.data.accountsByState[state])}
                    </span>
                  </li>
                ))}
            </ul>

            {overviewRead.data.caveats.length > 0 ? (
              <div className="mt-24 rounded-md border border-border bg-surface-sunken p-12">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  What these numbers mean
                </h3>
                <ul className="mt-8 space-y-4 text-xs text-text-muted">
                  {overviewRead.data.caveats.map((caveat) => (
                    <li key={caveat}>— {caveat}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </Panel>

      <Panel
        title="Incidents"
        description="Unresolved incidents from the incident log, live."
        action={
          incidents.status === 'ok' ? (
            <Link href="/incidents?status=UNRESOLVED" className="nx-btn-secondary">
              Open incident log
            </Link>
          ) : null
        }
      >
        {incidents.status !== 'ok' ? (
          <ReadFailure result={incidents} permission="admin:incident:read" />
        ) : (
          <div className="grid gap-12 p-16 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Open" value={exactCount(incidents.data.open)} hint="user impact ongoing" />
            <Stat
              label="Mitigated"
              value={exactCount(incidents.data.mitigated)}
              hint="impact stopped, not yet resolved"
            />
            {(['SEV1', 'SEV2'] as IncidentSeverity[]).map((severity) => (
              <Stat
                key={severity}
                label={`${severity} unresolved`}
                value={exactCount(incidents.data.bySeverity[severity] ?? 0)}
              />
            ))}
          </div>
        )}
      </Panel>

      <Panel
        title="Daily trends"
        description={`Daily rollups, last ${METRIC_WINDOW_DAYS} days (UTC). Today's point is partial.`}
      >
        <div className="grid gap-24 p-16 lg:grid-cols-2">
          {trends.map((metric) => (
            <SeriesBlock
              key={metric.key}
              label={metric.label}
              unit={metric.unit}
              result={metric.result}
              permission="analytics:dashboard:read"
            />
          ))}
        </div>
        {groups.map((group) => {
          const caveats = groupCaveats(group.metrics);
          return (
            <div key={group.title} className="border-t border-border p-16">
              <h3 className="text-sm font-semibold text-text">{group.title}</h3>
              <p className="mb-12 mt-2 text-xs text-text-muted">{group.description}</p>
              <div className="grid gap-24 lg:grid-cols-2">
                {group.metrics.map((metric) => (
                  <SeriesBlock
                    key={metric.key}
                    label={metric.label}
                    unit={metric.unit}
                    result={metric.result}
                    permission="analytics:dashboard:read"
                  />
                ))}
              </div>
              {caveats.length > 0 ? (
                <ul className="mt-12 space-y-4 rounded-md border border-border bg-surface-sunken p-12 text-xs text-text-muted">
                  {caveats.map((caveat) => (
                    <li key={caveat}>— {caveat}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
        <div className="border-t border-border p-16">
          <h3 className="mb-8 text-sm font-semibold text-text">Retention by signup date</h3>
          <p className="mb-12 text-xs text-text-muted">
            Last {RETENTION_WINDOW_DAYS} UTC signup days. A day appears only after its full return
            window closes; the newest signups cannot yet have D30 retention.
          </p>
          {retention === null ? (
            <PermissionNote label="Retention series" permission={RETENTION_PERMISSION} />
          ) : (
            <div className="grid gap-24 lg:grid-cols-3">
              {retention.map((metric) => (
                <SeriesBlock
                  key={metric.key}
                  label={metric.label}
                  unit={metric.unit}
                  result={metric.result}
                  permission={RETENTION_PERMISSION}
                />
              ))}
            </div>
          )}
        </div>
        {trendCaveats.length > 0 ? (
          <div className="border-t border-border p-16">
            <div className="rounded-md border border-border bg-surface-sunken p-12">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                What these series mean
              </h3>
              <ul className="mt-8 space-y-4 text-xs text-text-muted">
                {trendCaveats.map((caveat) => (
                  <li key={caveat}>— {caveat}</li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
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
        title="Product health"
        description="Ratios of recorded events, daily (UTC). Recorded counts can differ, so a ratio can exceed 1. A zero can also mean the denominator was zero that day."
      >
        <div className="grid gap-24 p-16 lg:grid-cols-2">
          {health.map((metric) => (
            <MetricBlock
              key={metric.key}
              label={metric.label}
              unit={metric.unit}
              result={metric.result}
            />
          ))}
        </div>
        <div className="border-t border-border p-16">
          <h3 className="mb-8 text-sm font-semibold text-text">
            Notification click-through, by category
          </h3>
          <DimensionTable
            label="Notification click-through"
            result={ctr}
            permission="analytics:metric:read:aggregate"
          />
        </div>
      </Panel>

      <Panel
        title="Retention"
        description={`Signup cohorts in the last ${RETENTION_WINDOW_DAYS} UTC days. Day 30 is available only after its full return window closes. Cohorts under 25 accounts are withheld by the server.`}
      >
        <CohortTable result={cohorts} />
      </Panel>

      <Panel
        title="Moderation queues"
        description={
          queues.status === 'ok'
            ? `${exactCount(queues.data.openCases)} open case(s) available to you, ${exactCount(queues.data.overdueCases)} past SLA. Not a platform total.`
            : 'Cases available to you, under your current reviewer scope. Not a platform total.'
        }
        action={
          queues.status === 'ok' ? (
            <Link href="/queues" className="nx-btn-secondary">
              Open queues
            </Link>
          ) : null
        }
      >
        {queues.status !== 'ok' ? (
          <ReadFailure result={queues} permission="moderation:queue:read" />
        ) : queues.data.rows.length === 0 ? (
          <Empty hint="Only open cases available to you under your current reviewer scope are counted.">
            No open cases available to you.
          </Empty>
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
              {queues.data.rows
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
function MetricBlock({
  label,
  unit,
  result,
}: {
  label: string;
  unit?: string;
  result: Aggregate<MetricResponse>;
}) {
  switch (result.status) {
    case 'ok':
      return <SeriesChart label={label} unit={unit} points={result.data.series} />;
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
 * One `GET /admin/dashboard/series` chart, in whichever of the four states the server answered.
 *
 * The points carry no dimension (the server keeps only the `"all"` total), so they are tagged `"all"` for
 * `SeriesChart`. `withheldDays` is shown under the chart when non-zero: a cohort date dropped under the
 * minimum-bucket rule is a gap, not a zero.
 */
function SeriesBlock({
  label,
  unit,
  result,
  permission,
}: {
  label: string;
  unit?: string;
  result: Aggregate<DashboardSeries>;
  permission: string;
}) {
  switch (result.status) {
    case 'ok': {
      const points: MetricPoint[] = result.data.points.map((point) => ({
        date: point.date,
        dimension: 'all',
        value: point.value,
        sampleSize: point.sampleSize ?? undefined,
      }));
      return (
        <div className="space-y-4">
          <SeriesChart label={label} unit={unit} points={points} />
          {result.data.withheldDays > 0 ? (
            <p className="text-xs text-text-subtle">
              {exactCount(result.data.withheldDays)} day(s) withheld: cohorts under 25 accounts are
              not shown. Those days are missing, not zero.
            </p>
          ) : null}
        </div>
      );
    }
    case 'forbidden':
      return <PermissionNote label={label} permission={permission} />;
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

/** A quiet in-panel note for a chart the viewer's roles cannot read. The rest of the page is unaffected. */
function PermissionNote({ label, permission }: { label: string; permission: string }) {
  return (
    <p className="rounded-md border border-border bg-surface-sunken p-12 text-sm text-text-muted">
      {label} needs <code className="rounded-sm bg-surface px-4 py-2">{permission}</code>, which
      your roles don&rsquo;t include.
    </p>
  );
}

/**
 * A dimensioned metric as its latest value per dimension.
 *
 * For `notification_ctr`, which has no `"all"` row: a single blended click-through across a security alert
 * and a like notification moves with the mix rather than the product, so the server never writes one and
 * this does not sum one. Each row is the most recent day that dimension has a value for, with the mean over
 * the window beside it.
 */
function DimensionTable({
  label,
  result,
  permission,
}: {
  label: string;
  result: Aggregate<MetricResponse>;
  permission: string;
}) {
  if (result.status === 'forbidden') {
    return <NoAccess permission={permission} />;
  }
  if (result.status === 'error') {
    return <ErrorState message={result.message} requestId={result.requestId} />;
  }
  if (result.status === 'insufficient') {
    return (
      <p className="text-sm text-text-muted">
        Not enough data to show safely. A figure computed from fewer than 25 people could identify
        one of them, so the server refuses it — this is not zero.
      </p>
    );
  }
  const byDimension = new Map<string, { date: string; value: number }[]>();
  for (const point of result.data.series) {
    const rows = byDimension.get(point.dimension) ?? [];
    rows.push({ date: point.date, value: Number(point.value) });
    byDimension.set(point.dimension, rows);
  }
  if (byDimension.size === 0) {
    return (
      <p className="text-sm text-text-muted">
        No {label.toLowerCase()} rows in this window. The daily rollup has not written any yet —
        which is not the same as zero.
      </p>
    );
  }
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
  return (
    <div className="overflow-x-auto">
      <table className="nx-table">
        <caption className="sr-only">
          {label} by category, last {METRIC_WINDOW_DAYS} days
        </caption>
        <thead>
          <tr>
            <th scope="col">Category</th>
            <th scope="col">Latest</th>
            <th scope="col">Day</th>
            <th scope="col">Mean over window</th>
          </tr>
        </thead>
        <tbody>
          {[...byDimension.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([dimension, rows]) => {
              const sorted = rows.slice().sort((a, b) => a.date.localeCompare(b.date));
              const latest = sorted.at(-1);
              const mean = sorted.reduce((sum, row) => sum + row.value, 0) / sorted.length;
              return (
                <tr key={dimension}>
                  <th scope="row" className="font-medium">
                    {humanise(dimension)}
                  </th>
                  <td className="nx-num">{latest ? percent.format(latest.value) : '—'}</td>
                  <td className="text-xs">{latest?.date ?? '—'}</td>
                  <td className="nx-num">{percent.format(mean)}</td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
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
