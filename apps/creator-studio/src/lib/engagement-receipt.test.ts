import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import {
  checkedEngagementSeries,
  readEngagementSeries,
  selectedEngagementWindow,
} from './engagement-receipt';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const from = '2026-12-01',
  to = '2026-12-30';
const zero = { reactions: 0, comments: 0, shares: 0, impressions: 0 };
const days = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10),
  ...zero,
  ...(i === 4 ? { reactions: 2, comments: 1, shares: 1, impressions: 10 } : {}),
}));
const valid = {
  from,
  to,
  postsCovered: 1,
  postsTruncated: false,
  days,
  totals: { reactions: 2, comments: 1, shares: 1, impressions: 10 },
};
beforeEach(() => vi.resetAllMocks());
it('exact native200 own 30-day series and real totals, no identity invented', async () => {
  vi.mocked(api).mockResolvedValue({ ...valid, totals: { ...valid.totals, date: null } });
  expect(await readEngagementSeries()).toEqual({ status: 'ready', series: valid });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/creators/me/engagement/series?days=30', {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('at actual post coverage cap500, truncation is true; account impressions may remain with no covered current posts', () => {
  expect(
    checkedEngagementSeries({ ...valid, postsCovered: 500, postsTruncated: true })?.postsTruncated,
  ).toBe(true);
  const validEmptyCurrent = {
    ...valid,
    postsCovered: 0,
    days: days.map((d) => ({ ...d, reactions: 0, comments: 0, shares: 0 })),
    totals: { ...zero, impressions: 10 },
  };
  expect(checkedEngagementSeries(validEmptyCurrent)).toEqual(validEmptyCurrent);
});
it.each([
  null,
  { ...valid, days: [] },
  { ...valid, from: '2026-12-02' },
  { ...valid, to: '2026-12-31' },
  { ...valid, days: [...days].reverse() },
  { ...valid, postsCovered: 501, postsTruncated: true },
  { ...valid, postsCovered: 500, postsTruncated: false },
  { ...valid, postsTruncated: true },
  { ...valid, totals: { ...valid.totals, reactions: 3 } },
  { ...valid, totals: { ...valid.totals, date: from } },
  { ...valid, days: days.map((d, i) => (i === 4 ? { ...d, comments: -1 } : d)) },
  { ...valid, days: days.map((d, i) => (i === 4 ? { ...d, impressions: undefined } : d)) },
])('malformed date/window/sum/coverage is unavailable, not zero %j', async (raw) => {
  vi.mocked(api).mockResolvedValue(raw);
  expect(await readEngagementSeries()).toEqual({ status: 'unavailable' });
});
it('native forbidden distinct from failed transport', async () => {
  vi.mocked(api)
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
    )
    .mockRejectedValueOnce(new Error('offline'));
  expect(await readEngagementSeries()).toEqual({ status: 'denied' });
  expect(await readEngagementSeries()).toEqual({ status: 'unavailable' });
});

it.each([7, 90] as const)(
  'exact selected %s-day native receipt and request, no silent fallback',
  async (window) => {
    const start = Date.UTC(2026, 8, 1);
    const interval = Array.from({ length: window }, (_, i) => ({
      date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      ...zero,
    }));
    const series = {
      ...valid,
      from: interval[0]?.date,
      to: interval.at(-1)?.date,
      days: interval,
      totals: zero,
    };
    vi.mocked(api).mockResolvedValueOnce(series).mockResolvedValueOnce(valid);
    expect(await readEngagementSeries(window)).toEqual({ status: 'ready', series });
    expect(api).toHaveBeenNthCalledWith(1, '/api/v1/creators/me/engagement/series?days=' + window, {
      expectedStatus: 200,
      cache: 'no-store',
    });
    expect(await readEngagementSeries(window)).toEqual({ status: 'unavailable' });
    expect(
      checkedEngagementSeries({ ...series, days: [interval[0], ...interval.slice(0, -1)] }, window),
    ).toBeNull();
    expect(
      checkedEngagementSeries({ ...series, postsCovered: 500, postsTruncated: false }, window),
    ).toBeNull();
  },
);
it.each(['', '07', '31', ['7', '90'], 30, null])('rejects noncanonical period %j', (raw) => {
  expect(selectedEngagementWindow(raw)).toBeNull();
});
