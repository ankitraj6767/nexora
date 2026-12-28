import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedExperimentFilter, checkedExperiment, readExperiment } from './experiment-read';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const now = new Date('2026-12-28T12:00:00Z');
const filter = { days: 7, before: '2026-12-28' };
const config = {
  enabled: true,
  windowDays: 3,
  minImpressions: 5000,
  maxRelativeIncrease: 0.2,
  minNegativeEvents: 20,
};
const flagKey = 'feed.personalised-ranking';
const day = {
  day: '2026-12-27',
  variant: 'CONTROL',
  pagesServed: 1,
  itemsServed: 2,
  impressions: 3,
  hidePost: 1,
  hideAuthor: 2,
  notInterested: 3,
  negative: 6,
  negativePerImpression: 2,
};
const guardrail = {
  flagKey,
  state: 'ARMED',
  armedFrom: '2026-12-27',
  lastEvaluatedAt: '2026-12-28T00:00:00Z',
  lastOutcome: 'INSUFFICIENT_DATA',
  controlImpressions: 0,
  controlNegative: 1,
  treatmentImpressions: 100,
  treatmentNegative: 0,
  controlRate: 0,
  treatmentRate: 0,
};
const base = {
  flagKey,
  experimentEnabled: true,
  flagEnabled: false,
  rolloutPercent: 20,
  guardrailConfig: config,
  guardrail,
  days: [day],
  nextCursor: '2026-12-21',
};
beforeEach(() => vi.resetAllMocks());
it('valid exact native day counts can exceed one negative per impression, and no-impression guardrail math stays native', () => {
  const parsed = checkedExperiment(base, filter, now);
  expect(parsed).toMatchObject(base);
  expect(
    checkedExperiment(
      {
        ...base,
        days: [{ ...day, variant: 'TREATMENT', impressions: 0, negativePerImpression: undefined }],
      },
      filter,
      now,
    )?.days[0]?.negativePerImpression,
  ).toBeNull();
  expect(
    checkedExperiment({ ...base, days: [], nextCursor: filter.before }, filter, now),
  ).toBeNull();
  expect(
    checkedExperiment({ ...base, days: [], nextCursor: '2026-12-21' }, filter, now)?.days,
  ).toEqual([]);
});
it('native omitted null guardrail, dates and idle retained comparison are valid without inference', () => {
  expect(
    checkedExperiment({ ...base, guardrail: undefined, nextCursor: undefined }, filter, now),
  ).toMatchObject({ guardrail: null, nextCursor: null });
  expect(
    checkedExperiment(
      {
        ...base,
        guardrail: {
          ...guardrail,
          lastOutcome: 'FLAG_OFF',
          state: 'TRIPPED',
          trippedAt: guardrail.lastEvaluatedAt,
        },
      },
      filter,
      now,
    )?.guardrail?.lastOutcome,
  ).toBe('FLAG_OFF');
  expect(
    checkedExperiment(
      {
        ...base,
        guardrail: {
          flagKey,
          state: 'ARMED',
          armedFrom: '2026-12-27',
          lastEvaluatedAt: guardrail.lastEvaluatedAt,
          lastOutcome: 'FLAG_MISSING',
          controlImpressions: 0,
          controlNegative: 0,
          treatmentImpressions: 0,
          treatmentNegative: 0,
        },
      },
      filter,
      now,
    )?.guardrail?.controlRate,
  ).toBeNull();
});
it.each([
  { rolloutPercent: 101 },
  { flagEnabled: 'false' },
  { guardrailConfig: { ...config, windowDays: 29 } },
  { guardrail: { ...guardrail, flagKey: 'wrong.flag' } },
  { guardrail: { ...guardrail, lastOutcome: ['FLAG_OFF'] } },
  { guardrail: { ...guardrail, treatmentRate: 0.1 } },
  { guardrail: { ...guardrail, state: 'TRIPPED' } },
  { guardrail: { ...guardrail, controlRate: null } },
  { guardrail: { ...guardrail, lastEvaluatedAt: null } },
  { days: [day, day] },
  { days: [{ ...day, variant: 'TREATMENT' }, day] },
  { days: [{ ...day, day: '2026-12-28' }] },
  { days: [{ ...day, day: '2026-12-20' }] },
  { days: [{ ...day, negative: 5 }] },
  { days: [{ ...day, negativePerImpression: 1 }] },
  { days: [{ ...day, impressions: 0, negativePerImpression: 0 }] },
  { days: [{ ...day, itemsServed: -1 }] },
  { nextCursor: '2026-12-20' },
  { nextCursor: '2026-02-30' },
])('unconfirmed native receipt is unavailable without partial counts %j', (patch) => {
  expect(checkedExperiment({ ...base, ...patch }, filter, now)).toBeNull();
});
it.each([
  { days: ['7', '90'] },
  { days: '0' },
  { days: '91' },
  { days: '07' },
  { days: '' },
  { before: ['2026-12-27'] },
  { before: '' },
  { before: '2026-02-30' },
  { before: '2026-12-31' },
])('invalid singular filter never defaults or broadens %j', (raw) => {
  expect(checkedExperimentFilter(raw, now)).toBeNull();
});
it('all native bounded day options and exact current UTC rollover consistent', () => {
  expect(checkedExperimentFilter({}, now)).toEqual({ days: 14 });
  expect(checkedExperimentFilter({ days: '1', before: '2026-12-28' }, now)).toEqual({
    days: 1,
    before: '2026-12-28',
  });
  expect(checkedExperimentFilter({ days: '90' }, now)).toEqual({ days: 90 });
  const midnight = new Date('2026-12-29T00:00:00Z');
  expect(
    checkedExperiment(
      { ...base, days: [{ ...day, day: '2026-12-29' }], nextCursor: '2026-12-23' },
      { days: 7 },
      now,
      midnight,
    ),
  ).not.toBeNull();
});
it('native exact bounded read preserves selected date/days and permission vs malformed result', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(base)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'))
    .mockResolvedValueOnce({ ...base, rolloutPercent: '100' });
  expect(await readExperiment(filter)).toMatchObject({ status: 'ok' });
  expect(api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/admin/feed/experiments?days=7&before=2026-12-28',
    { expectedStatus: 200, cache: 'no-store' },
  );
  expect(await readExperiment(filter)).toEqual({ status: 'forbidden' });
  expect(await readExperiment(filter)).toMatchObject({ status: 'error' });
  expect(await readExperiment({ days: 91 })).toMatchObject({ status: 'error' });
  expect(api).toHaveBeenCalledTimes(3);
});
