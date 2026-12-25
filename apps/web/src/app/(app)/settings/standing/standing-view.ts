import { api } from '@/lib/api';
export const appealUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
export function isStandingInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !UTC_INSTANT.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}
/** PostgreSQL timestamptz persists microseconds, while the creation record may still carry
 * the Java Instant's nanoseconds before flush. Accept its exact persisted microsecond, never
 * a millisecond-rounded or different deadline. */
export function matchesPersistedDeadline(created: string, stored: unknown): stored is string {
  if (!isStandingInstant(created) || !isStandingInstant(stored)) return false;
  const nanos = (value: string) =>
    BigInt(Date.parse(value.slice(0, 19) + 'Z')) * BigInt(1000000) +
    BigInt((value.slice(19, -1).replace(/^\./, '') || '0').padEnd(9, '0'));
  const original = nanos(created),
    persisted = nanos(stored),
    unit = BigInt(1000);
  if (original === persisted) return true;
  const remainder = ((original % unit) + unit) % unit;
  if (remainder === BigInt(0)) return false;
  const floor = original - remainder;
  return persisted === floor || (remainder >= BigInt(500) && persisted === floor + unit);
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
function optionalText(value: unknown): boolean {
  return value == null || typeof value === 'string';
}
function optionalTime(value: unknown): boolean {
  return value == null || isStandingInstant(value);
}
function uuid(value: unknown): value is string {
  return typeof value === 'string' && appealUuid.test(value);
}
export interface AccountStatus {
  activeStrikeWeight: number;
  activeStrikes: number;
  nextStrikeExpiry?: string | null;
  restrictions: { capability: string; expiresAt?: string | null }[];
  notices: {
    enforcementId: string;
    action: string;
    reason?: string | null;
    policyRule?: string | null;
    expiresAt?: string | null;
    appealable: boolean;
    decisionId?: string | null;
    createdAt: string;
  }[];
  inGoodStanding: boolean;
}
export interface MyAppeal {
  appealId: string;
  decisionId: string;
  status: string;
  outcome?: string | null;
  outcomeNote?: string | null;
  slaDeadline?: string | null;
  createdAt: string;
  decidedAt?: string | null;
}
export function readStanding(value: unknown): AccountStatus | null {
  if (
    !record(value) ||
    typeof value.activeStrikeWeight !== 'number' ||
    !Number.isFinite(value.activeStrikeWeight) ||
    value.activeStrikeWeight < 0 ||
    typeof value.activeStrikes !== 'number' ||
    !Number.isSafeInteger(value.activeStrikes) ||
    value.activeStrikes < 0 ||
    typeof value.inGoodStanding !== 'boolean' ||
    !optionalTime(value.nextStrikeExpiry) ||
    !Array.isArray(value.restrictions) ||
    !Array.isArray(value.notices) ||
    value.notices.length > 20
  )
    return null;
  const restrictions: unknown[] = value.restrictions;
  if (
    restrictions.some(
      (row) => !record(row) || !text(row.capability) || !optionalTime(row.expiresAt),
    )
  )
    return null;
  const notices: unknown[] = value.notices;
  const seen = new Set<string>();
  for (const notice of notices) {
    if (
      !record(notice) ||
      !uuid(notice.enforcementId) ||
      seen.has(notice.enforcementId) ||
      !text(notice.action) ||
      !optionalText(notice.reason) ||
      !optionalText(notice.policyRule) ||
      !optionalTime(notice.expiresAt) ||
      typeof notice.appealable !== 'boolean' ||
      (notice.decisionId != null && !uuid(notice.decisionId)) ||
      (notice.appealable && !uuid(notice.decisionId)) ||
      !isStandingInstant(notice.createdAt)
    )
      return null;
    seen.add(notice.enforcementId);
  }
  return value as unknown as AccountStatus;
}
export function readOwnAppealRows(value: unknown): MyAppeal[] | null {
  if (!Array.isArray(value) || value.length > 50) return null;
  const rows: unknown[] = value;
  const ids = new Set<string>();
  const decisions = new Set<string>();
  for (const row of rows) {
    if (
      !record(row) ||
      !uuid(row.appealId) ||
      !uuid(row.decisionId) ||
      ids.has(row.appealId) ||
      decisions.has(row.decisionId) ||
      !text(row.status) ||
      !optionalText(row.outcome) ||
      !optionalText(row.outcomeNote) ||
      !optionalTime(row.slaDeadline) ||
      !isStandingInstant(row.createdAt) ||
      !optionalTime(row.decidedAt)
    )
      return null;
    ids.add(row.appealId);
    decisions.add(row.decisionId);
  }
  return rows as MyAppeal[];
}
export function wholeStandingJson(headers: Headers): boolean {
  const type = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    type !== null &&
    !type.includes(',') &&
    type.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}
export async function loadOwnStanding(): Promise<AccountStatus | null> {
  let whole = false;
  const value = await api<unknown>('/api/v1/account-status', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 262144,
    onHeaders: (headers) => {
      whole = wholeStandingJson(headers);
    },
  });
  return whole ? readStanding(value) : null;
}
export async function loadOwnAppeals(): Promise<MyAppeal[] | null> {
  let whole = false;
  const value = await api<unknown>('/api/v1/appeals?limit=50', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 262144,
    onHeaders: (headers) => {
      whole = wholeStandingJson(headers);
    },
  });
  return whole ? readOwnAppealRows(value) : null;
}
