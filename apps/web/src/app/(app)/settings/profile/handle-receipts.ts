export const handleShape = /^[a-z0-9._]{3,24}$/;
export const userIdShape = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function normaliseHandle(value: string): string {
  return value.trim().replace(/^@/, '').toLowerCase();
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function utcInstant(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
  )
    return false;
  const seconds = value.slice(0, 19);
  const parsed = Date.parse(seconds + 'Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === seconds;
}

export function matchesOwnHandle(value: unknown, userId: string, currentHandle: string): boolean {
  const row = object(value);
  return row?.isSelf === true && row.userId === userId && row.handle === currentHandle;
}

export interface Availability {
  handle: string;
  available: boolean;
  reason: 'TAKEN' | 'INVALID' | 'CURRENT' | null;
  suggestions: string[];
  nextChangeAt: string | null;
}

export function readAvailability(value: unknown, expected: string): Availability | null {
  const row = object(value);
  if (row?.handle !== expected || typeof row.available !== 'boolean') return null;
  const reason = row.reason ?? null;
  if (
    row.available
      ? reason !== null
      : reason !== 'TAKEN' && reason !== 'INVALID' && reason !== 'CURRENT'
  )
    return null;
  const suggestions = row.suggestions;
  if (
    !Array.isArray(suggestions) ||
    suggestions.length > 10 ||
    !suggestions.every((s): s is string => typeof s === 'string' && handleShape.test(s))
  )
    return null;
  const next = row.nextChangeAt ?? null;
  if (next !== null && !utcInstant(next)) return null;
  return {
    handle: expected,
    available: row.available,
    reason: reason as Availability['reason'],
    suggestions,
    nextChangeAt: next,
  };
}

export interface Changed {
  handle: string;
  previousHandle: string;
  nextChangeAt: string;
}

export function readChanged(
  value: unknown,
  userId: string,
  previousHandle: string,
  expected: string,
): Changed | null {
  const row = object(value);
  return row?.userId === userId &&
    row.handle === expected &&
    row.previousHandle === previousHandle &&
    utcInstant(row.nextChangeAt)
    ? { handle: expected, previousHandle, nextChangeAt: row.nextChangeAt }
    : null;
}
