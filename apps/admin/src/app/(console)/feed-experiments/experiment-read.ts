import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type {
  FeedExperimentDay,
  FeedExperimentOverview,
  FeedGuardrailState,
  FeedGuardrailConfig,
} from '@/lib/types';
import { FLAG_KEY } from '../flags/receipt';

export type ExperimentFilter = { before?: string; days: number };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const positive = (value: unknown): value is number => count(value) && value > 0;
function date(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
function instant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}
function shift(value: string, days: number): string {
  const d = new Date(value + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function checkedExperimentFilter(
  raw: Record<string, string | string[] | undefined>,
  now = new Date(),
): ExperimentFilter | null {
  const days =
    raw.days === undefined
      ? 14
      : typeof raw.days === 'string' && /^([1-9]|[1-8][0-9]|90)$/.test(raw.days)
        ? Number(raw.days)
        : null;
  const before = raw.before;
  if (
    days === null ||
    (before !== undefined &&
      (!date(before) ||
        !date(shift(before, -days)) ||
        before > shift(now.toISOString().slice(0, 10), 1)))
  )
    return null;
  return before === undefined ? { days } : { days, before };
}
function checkedConfig(raw: unknown): FeedGuardrailConfig | null {
  const r = object(raw);
  if (
    !r ||
    typeof r.enabled !== 'boolean' ||
    !positive(r.windowDays) ||
    r.windowDays > 28 ||
    !positive(r.minImpressions) ||
    !positive(r.minNegativeEvents) ||
    typeof r.maxRelativeIncrease !== 'number' ||
    !Number.isFinite(r.maxRelativeIncrease) ||
    r.maxRelativeIncrease <= 0
  )
    return null;
  return {
    enabled: r.enabled,
    windowDays: r.windowDays,
    minImpressions: r.minImpressions,
    minNegativeEvents: r.minNegativeEvents,
    maxRelativeIncrease: r.maxRelativeIncrease,
  };
}
function matchingRate(
  raw: unknown,
  impressions: number,
  negatives: number,
  guardrail: boolean,
): boolean {
  // Native guardrail math uses 0 for a zero denominator; daily rows omit/null it. Neither is a measured zero rate.
  return impressions === 0
    ? guardrail
      ? raw === 0
      : raw == null
    : typeof raw === 'number' && Number.isFinite(raw) && raw === negatives / impressions;
}
function checkedGuardrail(raw: unknown, flagKey: string): FeedGuardrailState | null {
  const r = object(raw);
  if (
    r?.flagKey !== flagKey ||
    (r.state !== 'ARMED' && r.state !== 'TRIPPED') ||
    !date(r.armedFrom) ||
    (r.lastEvaluatedAt != null && !instant(r.lastEvaluatedAt)) ||
    (r.lastOutcome != null &&
      (typeof r.lastOutcome !== 'string' ||
        ![
          'WITHIN_THRESHOLD',
          'REGRESSION',
          'INSUFFICIENT_DATA',
          'FLAG_OFF',
          'FLAG_MISSING',
        ].includes(r.lastOutcome))) ||
    (r.lastOutcome == null) !== (r.lastEvaluatedAt == null) ||
    (r.trippedAt != null && !instant(r.trippedAt)) ||
    (r.state === 'TRIPPED' && r.trippedAt == null) ||
    !count(r.controlImpressions) ||
    !count(r.controlNegative) ||
    !count(r.treatmentImpressions) ||
    !count(r.treatmentNegative) ||
    (r.detail != null && (typeof r.detail !== 'string' || r.detail.length > 500))
  )
    return null;
  const noComparison = r.controlRate == null && r.treatmentRate == null;
  if (
    noComparison
      ? r.state === 'TRIPPED' ||
        r.controlImpressions !== 0 ||
        r.controlNegative !== 0 ||
        r.treatmentImpressions !== 0 ||
        r.treatmentNegative !== 0 ||
        (r.lastOutcome != null && r.lastOutcome !== 'FLAG_OFF' && r.lastOutcome !== 'FLAG_MISSING')
      : r.lastEvaluatedAt == null ||
        !matchingRate(r.controlRate, r.controlImpressions, r.controlNegative, true) ||
        !matchingRate(r.treatmentRate, r.treatmentImpressions, r.treatmentNegative, true)
  )
    return null;
  return {
    flagKey,
    state: r.state,
    armedFrom: r.armedFrom,
    lastEvaluatedAt: typeof r.lastEvaluatedAt === 'string' ? r.lastEvaluatedAt : null,
    lastOutcome: typeof r.lastOutcome === 'string' ? r.lastOutcome : null,
    controlImpressions: r.controlImpressions,
    controlNegative: r.controlNegative,
    treatmentImpressions: r.treatmentImpressions,
    treatmentNegative: r.treatmentNegative,
    controlRate: typeof r.controlRate === 'number' ? r.controlRate : null,
    treatmentRate: typeof r.treatmentRate === 'number' ? r.treatmentRate : null,
    trippedAt: typeof r.trippedAt === 'string' ? r.trippedAt : null,
    detail: typeof r.detail === 'string' ? r.detail : null,
  };
}
function checkedDay(raw: unknown): FeedExperimentDay | null {
  const r = object(raw);
  if (
    !r ||
    !date(r.day) ||
    (r.variant !== 'CONTROL' && r.variant !== 'TREATMENT') ||
    !count(r.pagesServed) ||
    !count(r.itemsServed) ||
    !count(r.impressions) ||
    !count(r.hidePost) ||
    !count(r.hideAuthor) ||
    !count(r.notInterested) ||
    !count(r.negative) ||
    r.hidePost + r.hideAuthor + r.notInterested !== r.negative ||
    !matchingRate(r.negativePerImpression, r.impressions, r.negative, false)
  )
    return null;
  return {
    day: r.day,
    variant: r.variant,
    pagesServed: r.pagesServed,
    itemsServed: r.itemsServed,
    impressions: r.impressions,
    hidePost: r.hidePost,
    hideAuthor: r.hideAuthor,
    notInterested: r.notInterested,
    negative: r.negative,
    negativePerImpression:
      typeof r.negativePerImpression === 'number' ? r.negativePerImpression : null,
  };
}
/** Native UTC day windows only. A request spanning midnight can legitimately return either day boundary. */
export function checkedExperiment(
  raw: unknown,
  filter: ExperimentFilter,
  started: Date,
  finished = started,
): FeedExperimentOverview | null {
  if (!checkedExperimentFilter({ days: String(filter.days), before: filter.before }, started))
    return null;
  const r = object(raw);
  if (
    !r ||
    typeof r.flagKey !== 'string' ||
    !FLAG_KEY.test(r.flagKey) ||
    typeof r.experimentEnabled !== 'boolean' ||
    typeof r.flagEnabled !== 'boolean' ||
    !count(r.rolloutPercent) ||
    r.rolloutPercent > 100 ||
    !Array.isArray(r.days) ||
    r.days.length > filter.days * 2 ||
    (r.nextCursor != null && !date(r.nextCursor))
  )
    return null;
  const guardrailConfig = checkedConfig(r.guardrailConfig);
  const guardrail = r.guardrail == null ? null : checkedGuardrail(r.guardrail, r.flagKey);
  if (!guardrailConfig || (r.guardrail != null && !guardrail)) return null;
  const days: FeedExperimentDay[] = [];
  let prior: FeedExperimentDay | null = null;
  for (const item of r.days as unknown[]) {
    const row = checkedDay(item);
    if (
      !row ||
      (prior !== null &&
        (row.day > prior.day ||
          (row.day === prior.day && (prior.variant !== 'CONTROL' || row.variant !== 'TREATMENT'))))
    )
      return null;
    days.push(row);
    prior = row;
  }
  const uppers = filter.before
    ? [filter.before]
    : [shift(started.toISOString().slice(0, 10), 1), shift(finished.toISOString().slice(0, 10), 1)];
  const nextCursor = typeof r.nextCursor === 'string' ? r.nextCursor : null;
  if (
    !uppers.some((upper) => {
      const lower = shift(upper, -filter.days);
      return (
        (nextCursor === null || nextCursor === lower) &&
        days.every((row) => row.day >= lower && row.day < upper)
      );
    })
  )
    return null;
  return {
    flagKey: r.flagKey,
    experimentEnabled: r.experimentEnabled,
    flagEnabled: r.flagEnabled,
    rolloutPercent: r.rolloutPercent,
    guardrailConfig,
    guardrail,
    days,
    nextCursor,
  };
}
export async function readExperiment(
  filter: ExperimentFilter,
): Promise<Read<FeedExperimentOverview>> {
  const started = new Date();
  const verified = checkedExperimentFilter(
    { before: filter.before, days: String(filter.days) },
    started,
  );
  if (!verified) return { status: 'error', message: 'Choose a valid UTC date and 1–90 days.' };
  const q = new URLSearchParams({ days: String(verified.days) });
  if (verified.before) q.set('before', verified.before);
  try {
    const raw = await api<unknown>('/api/v1/admin/feed/experiments?' + q.toString(), {
      expectedStatus: 200,
      cache: 'no-store',
    });
    const data = checkedExperiment(raw, verified, started, new Date());
    return data
      ? { status: 'ok', data }
      : { status: 'error', message: 'The feed experiment data could not be confirmed. Try again.' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return {
      status: 'error',
      message: 'The feed experiment information is unavailable. Try again.',
    };
  }
}
