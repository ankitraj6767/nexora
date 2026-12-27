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

const unconfirmedAggregate = {
  status: 'error',
  message: 'The server returned an unconfirmed aggregate. Try again.',
} as const;

async function aggregate<T>(
  path: string,
  parse: (raw: unknown) => T | null,
): Promise<Aggregate<T>> {
  try {
    const raw = await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' });
    const data = parse(raw);
    return data === null ? unconfirmedAggregate : { status: 'ok', data };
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

export function readMetric(
  metric: string,
  window: MetricWindow,
): Promise<Aggregate<MetricResponse>> {
  if (!PRIMARY_METRICS.has(metric) || !validWindow(window))
    return Promise.resolve(unconfirmedAggregate);
  const query = new URLSearchParams({ metric, from: window.from, to: window.to });
  return aggregate(`/api/v1/admin/metrics?${query.toString()}`, (raw) =>
    checkedMetricResponse(raw, metric, window),
  );
}

const DAY_MS = 86_400_000;
const dayDistance = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;
const actorSample = (raw: unknown): raw is number =>
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 25 && raw <= 2147483647;
const cohortOffsets = new Set([1, 7, 30]);
// Native CohortRow.retentionRate: exact four-decimal HALF_UP, with int32 counts (safe integer arithmetic).
const retentionRate = (retained: number, size: number) =>
  Math.floor((retained * 20_000 + size) / (size * 2)) / 10_000;
const mature = (date: string, offset: number, today: string) => dayDistance(date, today) > offset;

export function checkedCohortRows(
  raw: unknown,
  window: MetricWindow,
  today: string,
): CohortView[] | null {
  if (
    !validWindow(window) ||
    !utcDate(today) ||
    !Array.isArray(raw) ||
    raw.length > (dayDistance(window.from, window.to) + 1) * cohortOffsets.size
  )
    return null;
  const rows: CohortView[] = [];
  let priorDate = '',
    priorOffset = 0,
    priorSize = 0;
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !utcDate(row.cohortDate) ||
      row.cohortDate < window.from ||
      row.cohortDate > window.to ||
      row.cohortDate < priorDate ||
      typeof row.dayOffset !== 'number' ||
      !cohortOffsets.has(row.dayOffset) ||
      !mature(row.cohortDate, row.dayOffset, today) ||
      !actorSample(row.cohortSize) ||
      typeof row.retained !== 'number' ||
      !Number.isSafeInteger(row.retained) ||
      row.retained < 0 ||
      row.retained > row.cohortSize ||
      row.retentionRate !== retentionRate(row.retained, row.cohortSize) ||
      (row.cohortDate === priorDate &&
        (row.dayOffset <= priorOffset || row.cohortSize !== priorSize))
    )
      return null;
    rows.push({
      cohortDate: row.cohortDate,
      dayOffset: row.dayOffset,
      cohortSize: row.cohortSize,
      retained: row.retained,
      retentionRate: row.retentionRate,
    });
    priorDate = row.cohortDate;
    priorOffset = row.dayOffset;
    priorSize = row.cohortSize;
  }
  return rows;
}

export function readCohorts(window: MetricWindow): Promise<Aggregate<CohortView[]>> {
  if (!validWindow(window)) return Promise.resolve(unconfirmedAggregate);
  const query = new URLSearchParams({ from: window.from, to: window.to });
  return aggregate(`/api/v1/admin/cohorts?${query.toString()}`, (raw) =>
    checkedCohortRows(raw, window, trailingWindow(1).to),
  );
}

const VOLUME_KEYS = new Set<DashboardSeriesMetric>([
  'posts_created',
  'comments_created',
  'short_videos_created',
  'messages_sent',
  'reports_filed',
  'moderation_decisions',
  'follows_created',
  'friendships_created',
]);
const COHORT_KEYS = new Map<DashboardSeriesMetric, number>([
  ['new_registrations', 1],
  ['retention_d1', 1],
  ['retention_d7', 7],
  ['retention_d30', 30],
]);
const SHARE_KEYS = new Set<DashboardSeriesMetric>([
  'activation_rate',
  'dau_mau_ratio',
  'feed_composition_followed_share',
  'feed_composition_follow_share',
  'feed_composition_friend_share',
  'feed_composition_community_share',
  'feed_composition_page_share',
  'feed_composition_recommendation_share',
]);
const DASHBOARD_KEYS = new Set<DashboardSeriesMetric>([
  'dau',
  'wau',
  'mau',
  'report_rate_per_1k',
  'feed_ctr',
  'time_spent_minutes_per_actor',
  'weighted_video_watch_minutes_per_viewer',
  'posts_per_dau',
  'comments_per_dau',
  'messages_per_dau',
  ...VOLUME_KEYS,
  ...COHORT_KEYS.keys(),
  ...SHARE_KEYS,
]);

/** The selected native series, preserving withheld days separately from absent rows. */
export function checkedDashboardSeries(
  raw: unknown,
  metric: DashboardSeriesMetric,
  requestedWindows: readonly MetricWindow[],
): DashboardSeries | null {
  const row = object(raw);
  const cohortOffset = COHORT_KEYS.get(metric);
  const cohort = cohortOffset !== undefined;
  const volume = VOLUME_KEYS.has(metric);
  const source = cohort ? 'analytics_cohort' : 'analytics_daily_metric';
  if (
    !DASHBOARD_KEYS.has(metric) ||
    row?.metric !== metric ||
    row.source !== source ||
    !utcDate(row.from) ||
    !utcDate(row.to) ||
    !requestedWindows.some((w) => validWindow(w) && w.from === row.from && w.to === row.to) ||
    !Array.isArray(row.points) ||
    typeof row.withheldDays !== 'number' ||
    !Number.isSafeInteger(row.withheldDays) ||
    row.withheldDays < 0 ||
    (!cohort && row.withheldDays !== 0) ||
    !Array.isArray(row.caveats) ||
    row.caveats.length < 1 ||
    row.caveats.length > 4 ||
    row.caveats.some(
      (v: unknown) => typeof v !== 'string' || v.trim().length === 0 || v.length > 1000,
    )
  )
    return null;
  const days = dayDistance(row.from, row.to) + 1;
  const eligible = cohort ? Math.max(0, days - cohortOffset - 1) : days;
  if (
    days < 1 ||
    days > 92 ||
    row.points.length > eligible ||
    row.withheldDays > eligible - row.points.length
  )
    return null;
  const points: DashboardSeries['points'] = [];
  let prior = '';
  for (const value of row.points as unknown[]) {
    const point = object(value);
    if (
      !point ||
      !utcDate(point.date) ||
      point.date < row.from ||
      point.date > row.to ||
      point.date <= prior ||
      typeof point.value !== 'number' ||
      !Number.isFinite(point.value) ||
      point.value < 0 ||
      point.value > Number.MAX_SAFE_INTEGER ||
      (volume
        ? point.sampleSize != null || !Number.isSafeInteger(point.value)
        : !actorSample(point.sampleSize)) ||
      ((DISTINCT_COUNTS.has(metric) || metric === 'new_registrations') &&
        point.value !== point.sampleSize) ||
      (SHARE_KEYS.has(metric) && point.value > 1) ||
      (metric === 'activation_rate' && !mature(point.date, 7, row.to)) ||
      (cohort && !mature(point.date, cohortOffset, row.to))
    )
      return null;
    if (cohort && metric !== 'new_registrations') {
      const size = point.sampleSize as number;
      if (point.value > 1 || retentionRate(Math.round(point.value * size), size) !== point.value)
        return null;
    }
    points.push({
      date: point.date,
      value: point.value,
      sampleSize: volume ? null : (point.sampleSize as number),
    });
    prior = point.date;
  }
  return {
    metric,
    source,
    from: row.from,
    to: row.to,
    points,
    withheldDays: row.withheldDays,
    caveats: row.caveats as string[],
  };
}

/**
 * GET /admin/dashboard/series. The native API derives the UTC window at its own request time:
 * accept exactly one observed request window, including a real UTC midnight crossed during the read.
 */
export function readDashboardSeries(
  metric: DashboardSeriesMetric,
  days: number,
): Promise<Aggregate<DashboardSeries>> {
  if (!DASHBOARD_KEYS.has(metric) || !Number.isSafeInteger(days) || days < 1 || days > 92)
    return Promise.resolve(unconfirmedAggregate);
  const before = trailingWindow(days);
  const query = new URLSearchParams({ metric, days: String(days) });
  return aggregate(`/api/v1/admin/dashboard/series?${query.toString()}`, (raw) =>
    checkedDashboardSeries(raw, metric, [before, trailingWindow(days)]),
  );
}
