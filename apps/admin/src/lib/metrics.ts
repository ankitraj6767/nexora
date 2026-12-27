import { api, ApiError } from './api';
import type {
  CohortView,
  DashboardSeries,
  DashboardSeriesMetric,
  MetricPoint,
  MetricResponse,
} from './types';

/**
 * Reading the aggregate analytics surface, with every non-answer kept distinct.
 *
 * <h2>Four outcomes, and a dashboard must not merge any two of them</h2>
 * `GET /admin/metrics` can answer with a series; refuse the caller (`403`); refuse the *question*
 * (`422 AGGREGATE_MINIMUM_NOT_MET`, because a cell computed from fewer than 25 actors could identify
 * somebody); or fail. The server refuses small cells instead of returning zero precisely so an analyst
 * cannot mistake suppression for a real zero — a dashboard that rendered the `422` as an empty chart
 * would reintroduce the exact error the server went out of its way to prevent.
 *
 * `apiOrForbidden` is not enough here because it would throw on the `422`, and one small metric would
 * take down the overview. So this returns a tagged result per metric.
 */
export type Aggregate<T> =
  | { status: 'ok'; data: T }
  | { status: 'forbidden' }
  | { status: 'insufficient'; message: string }
  | { status: 'error'; message: string; requestId?: string };

async function aggregate<T>(path: string): Promise<Aggregate<T>> {
  try {
    return { status: 'ok', data: await api<T>(path) };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isForbidden) {
        return { status: 'forbidden' };
      }
      if (error.code === 'AGGREGATE_MINIMUM_NOT_MET') {
        return { status: 'insufficient', message: error.message };
      }
      if (error.isUnauthenticated) {
        // The shell redirects; rendering nothing for this panel is enough.
        return { status: 'forbidden' };
      }
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    throw error;
  }
}

/**
 * The trailing window the overview reads, as UTC calendar dates.
 *
 * UTC because `analytics_daily_metric` is keyed by UTC date. The server caps a range at 92 days.
 */
export function trailingWindow(days: number): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

const PRIMARY_METRICS = new Set([
  'dau',
  'wau',
  'mau',
  'meaningful_interactions',
  'meaningful_interactions_per_dau',
  'post_impressions',
  'post_success_rate',
  'upload_success_rate',
  'notification_ctr',
]);
const COUNTERS = [
  'hide_rate_per_1k',
  'report_rate_per_1k',
  'block_rate_per_100_dau',
  'notification_disable_rate_per_1k',
] as const;
const DISTINCT_COUNTS = new Set(['dau', 'wau', 'mau']);
const EVENT_COUNTS = new Set(['meaningful_interactions', 'post_impressions']);
// Current NotificationCategory values, the two producers' unknown fallback, and no blended total.
// Unknown category strings are not forwarded to a dashboard that promises no private analytics.
const NOTIFICATION_DIMENSIONS = new Set([
  'FOLLOW',
  'FOLLOW_REQUEST',
  'FRIEND_REQUEST',
  'FRIEND_ACCEPTED',
  'REACTION',
  'COMMENT',
  'REPLY',
  'MENTION',
  'COMMUNITY_INVITE',
  'COMMUNITY_JOIN_REQUEST',
  'COMMUNITY_POST_REMOVED',
  'MESSAGE',
  'MESSAGE_REQUEST_ACCEPTED',
  'EVENT_INVITE',
  'EVENT_REMINDER',
  'EVENT_DISCUSSION',
  'PAGE_ACTIVITY',
  'CREATOR_UPDATE',
  'SECURITY_ALERT',
  'ENFORCEMENT_NOTICE',
  'DATA_REQUEST_READY',
  'INVITE_ACCEPTED',
  'UNKNOWN',
  'unknown',
]);
type MetricWindow = { from: string; to: string };
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const utcDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const validWindow = (window: MetricWindow) =>
  utcDate(window.from) &&
  utcDate(window.to) &&
  window.from <= window.to &&
  Date.parse(window.to) - Date.parse(window.from) <= 92 * 86400000;

function checkedMetricPoints(
  raw: unknown,
  metric: string,
  window: MetricWindow,
): MetricPoint[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const rows: MetricPoint[] = [];
  const dimensions = metric === 'notification_ctr' ? NOTIFICATION_DIMENSIONS : new Set(['all']);
  const days = (Date.parse(window.to) - Date.parse(window.from)) / 86400000 + 1;
  if (raw.length > days * dimensions.size) return null;
  let prior = '';
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !utcDate(row.date) ||
      row.date < window.from ||
      row.date > window.to ||
      row.date < prior ||
      typeof row.dimension !== 'string' ||
      !dimensions.has(row.dimension) ||
      typeof row.value !== 'number' ||
      !Number.isFinite(row.value) ||
      row.value < 0 ||
      row.value > Number.MAX_SAFE_INTEGER ||
      typeof row.sampleSize !== 'number' ||
      !Number.isSafeInteger(row.sampleSize) ||
      row.sampleSize < 25 ||
      row.sampleSize > 2147483647 ||
      (EVENT_COUNTS.has(metric) && !Number.isSafeInteger(row.value)) ||
      (DISTINCT_COUNTS.has(metric) && row.value !== row.sampleSize)
    )
      return null;
    const key = row.date + ':' + row.dimension;
    if (seen.has(key)) return null;
    seen.add(key);
    prior = row.date;
    rows.push({
      date: row.date,
      dimension: row.dimension,
      value: row.value,
      sampleSize: row.sampleSize,
    });
  }
  return rows;
}

/** Native primary aggregate receipt: every requested metric and its mandatory four counters. */
export function checkedMetricResponse(
  raw: unknown,
  metric: string,
  window: MetricWindow,
): MetricResponse | null {
  const row = object(raw);
  if (
    !validWindow(window) ||
    !PRIMARY_METRICS.has(metric) ||
    row?.metric !== metric ||
    row.kind !== 'PRIMARY'
  )
    return null;
  const series = checkedMetricPoints(row.series, metric, window);
  const counterMap = object(row.counterMetrics);
  if (series === null || !counterMap || Object.keys(counterMap).length !== COUNTERS.length)
    return null;
  const counterMetrics: MetricResponse['counterMetrics'] = {};
  for (const key of COUNTERS) {
    const points = checkedMetricPoints(counterMap[key], key, window);
    if (points === null) return null;
    counterMetrics[key] = points;
  }
  return { metric, kind: 'PRIMARY', series, counterMetrics };
}

export async function readMetric(
  metric: string,
  window: MetricWindow,
): Promise<Aggregate<MetricResponse>> {
  const unavailable = {
    status: 'error',
    message: 'The server returned an unconfirmed aggregate. Try again.',
  } as const;
  if (!PRIMARY_METRICS.has(metric) || !validWindow(window)) return unavailable;
  const query = new URLSearchParams({ metric, from: window.from, to: window.to });
  try {
    const raw = await api<unknown>(`/api/v1/admin/metrics?${query.toString()}`, {
      expectedStatus: 200,
      cache: 'no-store',
    });
    const data = checkedMetricResponse(raw, metric, window);
    return data === null ? unavailable : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 422 && error.code === 'AGGREGATE_MINIMUM_NOT_MET')
        return { status: 'insufficient', message: error.message };
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'We could not reach the API. Try again.' };
  }
}

export function readCohorts(window: {
  from: string;
  to: string;
}): Promise<Aggregate<CohortView[]>> {
  const query = new URLSearchParams({ from: window.from, to: window.to });
  return aggregate<CohortView[]>(`/api/v1/admin/cohorts?${query.toString()}`);
}

/**
 * `GET /admin/dashboard/series`: one of the dashboard's daily rollups over the trailing `days` (the server
 * defaults to 30 and caps at 92).
 *
 * Needs `analytics:dashboard:read`; the `retention_*` metrics additionally need
 * `analytics:cohort:read:aggregate`, which the server checks per metric and answers with a `403`. A metric
 * series can still be refused as `AGGREGATE_MINIMUM_NOT_MET`, so every outcome stays distinct here too.
 */
export function readDashboardSeries(
  metric: DashboardSeriesMetric,
  days: number,
): Promise<Aggregate<DashboardSeries>> {
  const query = new URLSearchParams({ metric, days: String(days) });
  return aggregate<DashboardSeries>(`/api/v1/admin/dashboard/series?${query.toString()}`);
}
