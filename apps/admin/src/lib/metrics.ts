import { api, ApiError } from './api';
import type { CohortView, DashboardSeries, DashboardSeriesMetric, MetricResponse } from './types';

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

export function readMetric(
  metric: string,
  window: { from: string; to: string },
): Promise<Aggregate<MetricResponse>> {
  const query = new URLSearchParams({ metric, from: window.from, to: window.to });
  return aggregate<MetricResponse>(`/api/v1/admin/metrics?${query.toString()}`);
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
