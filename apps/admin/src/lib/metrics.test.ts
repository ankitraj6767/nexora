import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  checkedMetricResponse,
  readMetric,
  checkedCohortRows,
  checkedDashboardSeries,
  readCohorts,
  readDashboardSeries,
} from './metrics';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const window = { from: '2026-12-01', to: '2026-12-30' };
const point = { date: '2026-12-10', dimension: 'all', value: 25, sampleSize: 25 };
const counters = {
  hide_rate_per_1k: [{ ...point, value: 0.5 }],
  report_rate_per_1k: [],
  block_rate_per_100_dau: [],
  notification_disable_rate_per_1k: [],
};
const primary = { metric: 'dau', kind: 'PRIMARY', series: [point], counterMetrics: counters };
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());
it('selects exact current primary key, documented counters and native zero/missing series', () => {
  expect(checkedMetricResponse(primary, 'dau', window)).toEqual(primary);
  expect(checkedMetricResponse({ ...primary, series: [] }, 'dau', window)).toEqual({
    ...primary,
    series: [],
  });
  const empty = {
    ...primary,
    counterMetrics: Object.fromEntries(Object.keys(counters).map((k) => [k, []])),
  };
  expect(checkedMetricResponse(empty, 'dau', window)).toEqual(empty);
});
it.each([
  [{ ...primary, metric: 'wau' }, 'wrong metric'],
  [{ ...primary, kind: 'COUNTER' }, 'wrong kind'],
  [{ ...primary, counterMetrics: undefined }, 'missing counters'],
  [{ ...primary, counterMetrics: { ...counters, unrelated: [] } }, 'extra counter'],
  [
    { ...primary, counterMetrics: { ...counters, report_rate_per_1k: undefined } },
    'missing exact counter',
  ],
  [{ ...primary, series: null }, 'missing points'],
  [{ ...primary, series: [{ ...point, sampleSize: 24, value: 24 }] }, 'small actor sample'],
  [{ ...primary, series: [{ ...point, sampleSize: undefined }] }, 'unknown actor sample'],
  [{ ...primary, series: [{ ...point, value: 26 }] }, 'distinct count mismatch'],
  [{ ...primary, series: [{ ...point, date: '2026-12-31' }] }, 'outside window'],
  [{ ...primary, series: [{ ...point, date: '2026-02-31' }] }, 'invalid date'],
  [{ ...primary, series: [{ ...point, date: '2026-12-10T00:00:00Z' }] }, 'non UTC calendar date'],
  [{ ...primary, series: [point, point] }, 'duplicate date/dimension'],
  [{ ...primary, series: [point, { ...point, date: '2026-12-09' }] }, 'out of native date order'],
  [{ ...primary, series: [{ ...point, dimension: 'other' }] }, 'wrong total dimension'],
  [
    {
      ...primary,
      counterMetrics: {
        ...counters,
        hide_rate_per_1k: [{ ...point, value: 0.25, sampleSize: 24 }],
      },
    },
    'small counter sample',
  ],
  [
    { ...primary, counterMetrics: { ...counters, hide_rate_per_1k: [{ ...point, value: '0.5' }] } },
    'non numeric counter',
  ],
  [
    { ...primary, counterMetrics: { ...counters, hide_rate_per_1k: [{ ...point, value: -1 }] } },
    'negative counter',
  ],
  [
    {
      ...primary,
      counterMetrics: { ...counters, hide_rate_per_1k: [{ ...point, value: Infinity }] },
    },
    'non finite counter',
  ],
])('withholds malformed whole receipt: %s %s', (raw, label) => {
  expect(checkedMetricResponse(raw, 'dau', window), label).toBeNull();
});
it('accepts legitimate current dimensioned notification rows, not an invented blended total or raw category text', () => {
  const row = {
    ...primary,
    metric: 'notification_ctr',
    series: [
      { ...point, dimension: 'COMMENT', value: 1.5 },
      { ...point, dimension: 'unknown', value: 0 },
    ],
  };
  expect(checkedMetricResponse(row, 'notification_ctr', window)).toEqual(row);
  expect(
    checkedMetricResponse(
      { ...row, series: [{ ...point, value: 0.5 }] },
      'notification_ctr',
      window,
    ),
  ).toBeNull();
  expect(
    checkedMetricResponse(
      { ...row, series: [{ ...point, dimension: 'synthetic_private_label' }] },
      'notification_ctr',
      window,
    ),
  ).toBeNull();
});
it('preserves event-count and ratio semantics, permitting >1 but not rounding a count', () => {
  const ratio = { ...primary, metric: 'upload_success_rate', series: [{ ...point, value: 1.2 }] };
  expect(checkedMetricResponse(ratio, 'upload_success_rate', window)).toEqual(ratio);
  const count = { ...primary, metric: 'post_impressions', series: [{ ...point, value: 42 }] };
  expect(checkedMetricResponse(count, 'post_impressions', window)).toEqual(count);
  expect(
    checkedMetricResponse(
      { ...count, series: [{ ...point, value: 1.5 }] },
      'post_impressions',
      window,
    ),
  ).toBeNull();
});
it('requests exact native 200 and original UTC window, rejects malformed payload not fake empty', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(primary)
    .mockResolvedValueOnce({ ...primary, kind: 'WRONG' });
  expect(await readMetric('dau', window)).toEqual({ status: 'ok', data: primary });
  expect(api).toHaveBeenCalledWith(
    '/api/v1/admin/metrics?metric=dau&from=2026-12-01&to=2026-12-30',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(await readMetric('dau', window)).toMatchObject({ status: 'error' });
});
it.each([
  ['dau', { from: '2026-02-31', to: window.to }],
  ['dau', { from: window.to, to: window.from }],
  ['dau', { from: '2025-01-01', to: window.to }],
  ['not_a_current_metric', window],
] as const)('does not issue an out-of-contract read %s %s', async (metric, range) => {
  expect(await readMetric(metric, range)).toMatchObject({ status: 'error' });
  expect(api).not.toHaveBeenCalled();
});
it('distinguishes exact native suppression from unrelated failure, denial and unavailable transport', async () => {
  const error = (status: number, code: string) =>
    new ApiError(status, { error: { code, message: 'Synthetic refusal' } }, 'Synthetic');
  vi.mocked(api)
    .mockRejectedValueOnce(error(422, 'AGGREGATE_MINIMUM_NOT_MET'))
    .mockRejectedValueOnce(error(500, 'AGGREGATE_MINIMUM_NOT_MET'))
    .mockRejectedValueOnce(error(422, 'VALIDATION_FAILED'))
    .mockRejectedValueOnce(error(403, 'FORBIDDEN'))
    .mockRejectedValueOnce(error(401, 'SESSION_REVOKED'))
    .mockRejectedValueOnce(new Error('Synthetic transport failure'));
  expect(await readMetric('dau', window)).toMatchObject({ status: 'insufficient' });
  expect(await readMetric('dau', window)).toMatchObject({ status: 'error' });
  expect(await readMetric('dau', window)).toMatchObject({ status: 'error' });
  expect(await readMetric('dau', window)).toEqual({ status: 'forbidden' });
  expect(await readMetric('dau', window)).toMatchObject({ status: 'error' });
  expect(await readMetric('dau', window)).toMatchObject({ status: 'error' });
});

const today = '2026-12-30';
const longRange = { from: '2026-11-01', to: today };
const cohortRow = {
  cohortDate: '2026-11-10',
  dayOffset: 30,
  cohortSize: 32,
  retained: 7,
  retentionRate: 0.2188,
};
const shortSeries = {
  metric: 'dau',
  source: 'analytics_daily_metric',
  ...window,
  points: [{ date: point.date, value: point.value, sampleSize: point.sampleSize }],
  withheldDays: 0,
  caveats: ['Native rollup qualification'],
};
const retention = {
  metric: 'retention_d30',
  source: 'analytics_cohort',
  ...longRange,
  points: [
    {
      date: cohortRow.cohortDate,
      value: cohortRow.retentionRate,
      sampleSize: cohortRow.cohortSize,
    },
  ],
  withheldDays: 1,
  caveats: ['Native cohort qualification'],
};
it('accepts native retention rows with exact rounded counts, empty and historical window semantics', () => {
  expect(checkedCohortRows([cohortRow], longRange, today)).toEqual([cohortRow]);
  expect(checkedCohortRows([], longRange, today)).toEqual([]);
  // The requested range selects signup dates, not the observation cutoff; a historical query can include D30.
  expect(checkedCohortRows([cohortRow], { from: '2026-11-01', to: '2026-11-12' }, today)).toEqual([
    cohortRow,
  ]);
  const earlier = { ...cohortRow, dayOffset: 1, retained: 0, retentionRate: 0 };
  expect(checkedCohortRows([earlier, cohortRow], longRange, today)).toEqual([earlier, cohortRow]);
});
it.each([
  [{ ...cohortRow, cohortSize: 24 }, 'small cohort'],
  [{ ...cohortRow, retained: 33 }, 'impossible retained'],
  [{ ...cohortRow, retentionRate: 0.2187 }, 'incorrect HALF_UP rate'],
  [{ ...cohortRow, dayOffset: 14 }, 'unsupported offset'],
  [{ ...cohortRow, cohortDate: '2026-12-01' }, 'unclosed D30'],
  [{ ...cohortRow, cohortDate: '2026-10-31' }, 'wrong signup window'],
  [{ ...cohortRow, cohortDate: '2026-11-31' }, 'invalid calendar date'],
] as const)('rejects cohort row %s %s', (row, label) => {
  expect(checkedCohortRows([row], longRange, today), label).toBeNull();
});
it('rejects duplicate, unsorted and conflicting same-cohort sizes rather than mixing rates', () => {
  const day1 = { ...cohortRow, dayOffset: 1 };
  expect(checkedCohortRows([cohortRow, cohortRow], longRange, today)).toBeNull();
  expect(checkedCohortRows([cohortRow, day1], longRange, today)).toBeNull();
  expect(
    checkedCohortRows(
      [day1, { ...cohortRow, cohortSize: 35, retentionRate: 0.2 }],
      longRange,
      today,
    ),
  ).toBeNull();
});
it('validates current metric/source/window, true empty daily series and known withholding distinction', () => {
  expect(checkedDashboardSeries(shortSeries, 'dau', [window])).toEqual(shortSeries);
  expect(checkedDashboardSeries({ ...shortSeries, points: [] }, 'dau', [window])).toEqual({
    ...shortSeries,
    points: [],
  });
  expect(checkedDashboardSeries(retention, 'retention_d30', [longRange])).toEqual(retention);
  expect(
    checkedDashboardSeries({ ...retention, points: [] }, 'retention_d30', [longRange]),
  ).toEqual({ ...retention, points: [] });
});
it.each([
  [{ ...shortSeries, metric: 'wau' }, 'wrong key'],
  [{ ...shortSeries, source: 'analytics_cohort' }, 'wrong source'],
  [{ ...shortSeries, from: '2026-12-02' }, 'wrong window'],
  [{ ...shortSeries, to: '2026-12-31' }, 'wrong end'],
  [{ ...shortSeries, withheldDays: 1 }, 'daily withholding must be native 422 not success'],
  [{ ...shortSeries, caveats: [] }, 'missing native caveats'],
  [
    { ...shortSeries, points: [{ ...shortSeries.points[0], sampleSize: 24, value: 24 }] },
    'small sample',
  ],
  [
    { ...shortSeries, points: [{ ...shortSeries.points[0], sampleSize: null }] },
    'missing defined sample',
  ],
  [{ ...shortSeries, points: [{ ...shortSeries.points[0], value: 26 }] }, 'distinct mismatch'],
  [{ ...shortSeries, points: [{ ...shortSeries.points[0], date: '2026-12-31' }] }, 'outside date'],
  [{ ...shortSeries, points: [shortSeries.points[0], shortSeries.points[0]] }, 'duplicate day'],
  [
    {
      ...shortSeries,
      points: [shortSeries.points[0], { ...shortSeries.points[0], date: '2026-12-09' }],
    },
    'unsorted day',
  ],
] as const)('rejects malformed daily series %s %s', (row, label) => {
  expect(checkedDashboardSeries(row, 'dau', [window]), label).toBeNull();
});
it('volume count accepts native omitted/null sample and refuses invented actor size or fractional count', () => {
  const row = { ...shortSeries, metric: 'posts_created', points: [{ date: point.date, value: 0 }] };
  expect(checkedDashboardSeries(row, 'posts_created', [window])).toEqual({
    ...row,
    points: [{ ...row.points[0], sampleSize: null }],
  });
  expect(
    checkedDashboardSeries(
      { ...row, points: [{ ...row.points[0], sampleSize: null }] },
      'posts_created',
      [window],
    ),
  ).not.toBeNull();
  expect(
    checkedDashboardSeries(
      { ...row, points: [{ ...row.points[0], sampleSize: 25 }] },
      'posts_created',
      [window],
    ),
  ).toBeNull();
  expect(
    checkedDashboardSeries(
      { ...row, points: [{ ...row.points[0], value: 0.2 }] },
      'posts_created',
      [window],
    ),
  ).toBeNull();
});
it('preserves actual ratio kinds, cohort maturity and exact feasible rounded retention rate', () => {
  const ratio = {
    ...shortSeries,
    metric: 'feed_ctr',
    points: [{ date: point.date, value: 1.2, sampleSize: 25 }],
  };
  expect(checkedDashboardSeries(ratio, 'feed_ctr', [window])).toEqual(ratio);
  expect(
    checkedDashboardSeries({ ...ratio, metric: 'dau_mau_ratio' }, 'dau_mau_ratio', [window]),
  ).toBeNull();
  expect(
    checkedDashboardSeries(
      { ...retention, points: [{ ...retention.points[0], value: 0.2187 }] },
      'retention_d30',
      [longRange],
    ),
  ).toBeNull();
  expect(
    checkedDashboardSeries(
      { ...retention, points: [{ ...retention.points[0], date: '2026-11-30' }] },
      'retention_d30',
      [longRange],
    ),
  ).toBeNull();
  expect(
    checkedDashboardSeries({ ...retention, withheldDays: 30 }, 'retention_d30', [longRange]),
  ).toBeNull();
  expect(
    checkedDashboardSeries(
      { ...retention, ...window, points: [], withheldDays: 0 },
      'retention_d30',
      [window],
    ),
  ).not.toBeNull();
  expect(
    checkedDashboardSeries(
      { ...retention, ...window, points: [], withheldDays: 1 },
      'retention_d30',
      [window],
    ),
  ).toBeNull();
});
it('reads exact native cohort and series endpoints with pinned current UTC window', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(today + 'T12:00:00Z'));
  vi.mocked(api).mockResolvedValueOnce([cohortRow]).mockResolvedValueOnce(shortSeries);
  expect(await readCohorts(longRange)).toEqual({ status: 'ok', data: [cohortRow] });
  expect(await readDashboardSeries('dau', 30)).toEqual({ status: 'ok', data: shortSeries });
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/admin/cohorts?from=2026-11-01&to=2026-12-30', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(api).toHaveBeenNthCalledWith(2, '/api/v1/admin/dashboard/series?metric=dau&days=30', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('accepts exact native new UTC window only when rollover occurs during the read', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(today + 'T23:59:59Z'));
  const next = { ...shortSeries, from: '2026-12-02', to: '2026-12-31' };
  vi.mocked(api).mockImplementationOnce(() => {
    vi.setSystemTime(new Date('2026-12-31T00:00:01Z'));
    return Promise.resolve(next);
  });
  expect(await readDashboardSeries('dau', 30)).toEqual({ status: 'ok', data: next });
  vi.mocked(api).mockResolvedValueOnce({ ...next, to: '2027-01-01' });
  expect(await readDashboardSeries('dau', 30)).toMatchObject({ status: 'error' });
});
it('invalid cohorts and wrong native suppression status stay unavailable, never invented empty', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(today + 'T12:00:00Z'));
  vi.mocked(api)
    .mockResolvedValueOnce([{ ...cohortRow, cohortSize: 20 }])
    .mockRejectedValueOnce(
      new ApiError(
        422,
        { error: { code: 'AGGREGATE_MINIMUM_NOT_MET', message: 'Suppressed fixture' } },
        'Suppressed',
      ),
    )
    .mockRejectedValueOnce(
      new ApiError(
        500,
        { error: { code: 'AGGREGATE_MINIMUM_NOT_MET', message: 'Wrong status' } },
        'Unavailable',
      ),
    )
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic transport failure'));
  expect(await readCohorts(longRange)).toMatchObject({ status: 'error' });
  expect(await readDashboardSeries('dau', 30)).toMatchObject({ status: 'insufficient' });
  expect(await readDashboardSeries('dau', 30)).toMatchObject({ status: 'error' });
  expect(await readCohorts(longRange)).toEqual({ status: 'forbidden' });
  expect(await readDashboardSeries('dau', 30)).toMatchObject({ status: 'error' });
});
