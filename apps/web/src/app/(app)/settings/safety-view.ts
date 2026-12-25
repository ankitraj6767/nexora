import { api } from '@/lib/api';
import type { InteractionLimitView, InteractionSurface, MutedKeywordView } from '@/lib/types';

const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const day = BigInt(86400000000000);
function nanos(value: unknown): bigint | null {
  if (typeof value !== 'string' || !utc.test(value)) return null;
  const millis = Date.parse(value.slice(0, 19) + 'Z');
  if (
    !Number.isFinite(millis) ||
    new Date(millis).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    return null;
  return (
    BigInt(millis) * BigInt(1000000) +
    BigInt((value.slice(19, -1).replace(/^\./, '') || '0').padEnd(9, '0'))
  );
}
export function safetyInstant(value: unknown): value is string {
  return nanos(value) !== null;
}
/** Native Java Instant receipts can carry nanos before PostgreSQL timestamptz persists micros. */
export function safetyTimesMatch(left: unknown, right: unknown, persisted = false): boolean {
  const a = nanos(left),
    b = nanos(right);
  if (a === null || b === null) return left == null && right == null;
  if (a === b) return true;
  if (!persisted) return false;
  const unit = BigInt(1000),
    remainder = ((a % unit) + unit) % unit;
  return (
    remainder !== BigInt(0) &&
    (b === a - remainder || (remainder >= BigInt(500) && b === a - remainder + unit))
  );
}
export function exactSafetyDuration(start: unknown, end: unknown, days: number): boolean {
  const a = nanos(start),
    b = nanos(end);
  return (
    a !== null && b !== null && Number.isInteger(days) && days > 0 && b - a === BigInt(days) * day
  );
}
export function wholeSafetyJson(headers: Headers): boolean {
  const media = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    media !== null &&
    !media.includes(',') &&
    media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}
export function validSurfaces(value: unknown): value is InteractionSurface[] {
  return (
    Array.isArray(value) &&
    value.length <= 3 &&
    new Set(value).size === value.length &&
    value.every((row: unknown) => row === 'COMMENTS' || row === 'MESSAGES' || row === 'MENTIONS')
  );
}
export function parseSafetyLimits(value: unknown): InteractionLimitView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.active !== 'boolean' ||
    typeof row.nonFollowers !== 'boolean' ||
    typeof row.recentFollowers !== 'boolean' ||
    !validSurfaces(row.surfaces)
  )
    return null;
  if (!row.active) {
    if (
      row.enabledAt != null ||
      row.expiresAt != null ||
      row.surfaces.length ||
      row.nonFollowers ||
      row.recentFollowers
    )
      return null;
  } else {
    if (!row.surfaces.length || (!row.nonFollowers && !row.recentFollowers)) return null;
    const start = nanos(row.enabledAt),
      end = nanos(row.expiresAt);
    if (
      start === null ||
      end === null ||
      end - start < day ||
      end - start > day * BigInt(28) ||
      (end - start) % day !== BigInt(0)
    )
      return null;
  }
  return value as InteractionLimitView;
}
export function sameSafetyLimits(
  left: InteractionLimitView,
  right: InteractionLimitView,
  persisted = false,
): boolean {
  return (
    left.active === right.active &&
    left.nonFollowers === right.nonFollowers &&
    left.recentFollowers === right.recentFollowers &&
    left.surfaces.length === right.surfaces.length &&
    left.surfaces.every((row) => right.surfaces.includes(row)) &&
    safetyTimesMatch(left.enabledAt, right.enabledAt, persisted) &&
    safetyTimesMatch(left.expiresAt, right.expiresAt, persisted)
  );
}
export async function readSafetyLimits(): Promise<InteractionLimitView | null> {
  let complete = false;
  const view = await api<unknown>('/api/v1/users/me/interaction-limits', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 32768,
    onHeaders: (headers) => {
      complete = wholeSafetyJson(headers);
    },
  });
  return complete ? parseSafetyLimits(view) : null;
}

export function parseMutedKeywords(value: unknown): MutedKeywordView[] | null {
  if (!Array.isArray(value) || value.length > 1000) return null;
  const rows: unknown[] = value;
  const seen = new Set<string>();
  for (const value of rows) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (
      typeof row.keyword !== 'string' ||
      !row.keyword ||
      row.keyword.length > 80 ||
      seen.has(row.keyword) ||
      !['ALL', 'FEED', 'NOTIFICATIONS'].includes(typeof row.scope === 'string' ? row.scope : '') ||
      !safetyInstant(row.createdAt)
    )
      return null;
    if (row.expiresAt != null) {
      const start = nanos(row.createdAt),
        end = nanos(row.expiresAt);
      if (start === null || end === null || end <= start) return null;
    }
    seen.add(row.keyword);
  }
  return rows as MutedKeywordView[];
}
export function sameMutedKeyword(
  left: MutedKeywordView | undefined,
  right: MutedKeywordView | undefined,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.keyword === right.keyword &&
    left.scope === right.scope &&
    safetyTimesMatch(left.createdAt, right.createdAt) &&
    safetyTimesMatch(left.expiresAt, right.expiresAt)
  );
}
export async function readMutedKeywords(): Promise<MutedKeywordView[] | null> {
  let complete = false;
  const view = await api<unknown>('/api/v1/graph/muted-keywords', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 262144,
    onHeaders: (headers) => {
      complete = wholeSafetyJson(headers);
    },
  });
  return complete ? parseMutedKeywords(view) : null;
}
