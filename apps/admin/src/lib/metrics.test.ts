import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { checkedMetricResponse, readMetric } from './metrics';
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
