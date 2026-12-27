import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type {
  SecuritySignal,
  SecuritySummary,
  SignalGroupSummary,
  SignalTypeCount,
  SignalTopAccount,
} from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { targetView } from './signal-receipt';

export const REVIEW_SIGNAL_TYPES = [
  'SUSPICIOUS_LOGIN',
  'LOGIN_FAILURE_BURST',
  'CREDENTIAL_STUFFING',
  'ATO_SEQUENCE',
  'ACCOUNT_SECURITY_CHANGE',
  'REGISTRATION_CLUSTER',
  'SIGNUP_VELOCITY_DEVICE',
  'DUPLICATE_CONTENT',
  'FOLLOW_CHURN',
  'SUSPICIOUS_LINK',
  'BLOCKED_LINK',
  'RATE_LIMIT_VIOLATION',
] as const;
export const REVIEW_WINDOWS = [
  { value: 'P1D', label: 'Last 24 hours' },
  { value: 'P7D', label: 'Last 7 days' },
  { value: 'P30D', label: 'Last 30 days' },
] as const;
// Exact existing SecurityReviewService.Group membership, not a new grouping or scoring rule.
const GROUPS = [
  ['SUSPICIOUS_LOGINS', ['SUSPICIOUS_LOGIN', 'LOGIN_FAILURE_BURST', 'CREDENTIAL_STUFFING']],
  [
    'SUSPECTED_BOTS',
    [
      'REGISTRATION_CLUSTER',
      'SIGNUP_VELOCITY_DEVICE',
      'DUPLICATE_CONTENT',
      'FOLLOW_CHURN',
      'BLOCKED_LINK',
      'SUSPICIOUS_LINK',
    ],
  ],
  ['ATO_SEQUENCES', ['ATO_SEQUENCE']],
  ['RATE_LIMIT_VIOLATIONS', ['RATE_LIMIT_VIOLATION']],
] as const;
const types = new Set<string>(REVIEW_SIGNAL_TYPES),
  statuses = new Set(['OPEN', 'ACKNOWLEDGED', 'DISMISSED', 'ALL']);
const windowMs: Record<string, number> = { P1D: 86_400_000, P7D: 604_800_000, P30D: 2_592_000_000 };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const cursorValue = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(v);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
type Filters = { type?: string; status: string; subjectUserId?: string; minScore?: string };
type SignalPage = { items: SecuritySignal[]; nextCursor: string | null };
function validFilters(f: Filters, cursor?: string) {
  return (
    (f.type === undefined || types.has(f.type)) &&
    statuses.has(f.status) &&
    (f.subjectUserId === undefined || uuid(f.subjectUserId)) &&
    (f.minScore === undefined ||
      (/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(f.minScore) &&
        Number.isFinite(Number(f.minScore)) &&
        Number(f.minScore) >= 0)) &&
    (cursor === undefined || cursorValue(cursor))
  );
}
export function checkedSecuritySummary(
  raw: unknown,
  window: string,
  elapsedMs: number,
): SecuritySummary | null {
  if (!Object.hasOwn(windowMs, window)) return null;
  const expected = windowMs[window];
  const s = object(raw),
    start = instant(s?.windowStart),
    generated = instant(s?.generatedAt);
  if (
    !expected ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs < 0 ||
    !s ||
    !start ||
    !generated ||
    typeof s.windowStart !== 'string' ||
    typeof s.generatedAt !== 'string' ||
    !Array.isArray(s.groups) ||
    s.groups.length !== GROUPS.length
  )
    return null;
  // The server captures windowStart before its reads and generatedAt afterward. The interval is the
  // selected duration plus server work, bounded by the actual observed request elapsed time.
  const span = Date.parse(generated) - Date.parse(start);
  if (span < expected - 1 || span > expected + Math.ceil(elapsedMs) + 2) return null;
  const groups: SignalGroupSummary[] = [];
  for (const [i, [name, members]] of GROUPS.entries()) {
    const row = object(s.groups[i]);
    const last = instant(row?.lastSeenAt);
    const listedTypes = row?.types;
    if (
      row?.group !== name ||
      !Array.isArray(listedTypes) ||
      listedTypes.length !== members.length ||
      members.some((member, index) => listedTypes[index] !== member) ||
      !count(row.signals) ||
      !count(row.occurrences) ||
      !count(row.open) ||
      row.open > row.signals ||
      row.occurrences < row.signals ||
      (row.signals > 0 ? !last || last < start : row.lastSeenAt != null) ||
      !Array.isArray(row.byType) ||
      row.byType.length > members.length ||
      !Array.isArray(row.topAccounts) ||
      row.topAccounts.length > 5
    )
      return null;
    const byType: SignalTypeCount[] = [],
      seenTypes = new Set<string>();
    let signals = 0,
      occurrences = 0;
    for (const value of row.byType as unknown[]) {
      const t = object(value);
      if (
        !t ||
        typeof t.type !== 'string' ||
        !(members as readonly string[]).includes(t.type) ||
        seenTypes.has(t.type) ||
        !count(t.signals) ||
        t.signals === 0 ||
        !count(t.occurrences) ||
        t.occurrences < t.signals ||
        !count(t.accounts) ||
        t.accounts > t.signals
      )
        return null;
      signals += t.signals;
      occurrences += t.occurrences;
      if (!Number.isSafeInteger(signals) || !Number.isSafeInteger(occurrences)) return null;
      seenTypes.add(t.type);
      byType.push({
        type: t.type,
        signals: t.signals,
        occurrences: t.occurrences,
        accounts: t.accounts,
      });
    }
    if (signals !== row.signals || occurrences !== row.occurrences) return null;
    const topAccounts: SignalTopAccount[] = [],
      seenAccounts = new Set<string>();
    let prev: SignalTopAccount | null = null;
    for (const value of row.topAccounts as unknown[]) {
      const t = object(value),
        seen = instant(t?.lastSeenAt);
      if (
        !t ||
        !uuid(t.userId) ||
        seenAccounts.has(t.userId.toLowerCase()) ||
        !count(t.signals) ||
        t.signals === 0 ||
        !count(t.occurrences) ||
        t.occurrences < t.signals ||
        !seen ||
        seen < start ||
        typeof t.lastSeenAt !== 'string' ||
        (prev !== null &&
          (t.occurrences > prev.occurrences ||
            (t.occurrences === prev.occurrences &&
              t.userId.toLowerCase() <= prev.userId.toLowerCase())))
      )
        return null;
      // Top accounts are a separate native query; no atomic cross-query total is inferred.
      prev = {
        userId: t.userId,
        signals: t.signals,
        occurrences: t.occurrences,
        lastSeenAt: t.lastSeenAt,
      };
      seenAccounts.add(t.userId.toLowerCase());
      topAccounts.push(prev);
    }
    groups.push({
      group: name,
      types: [...members],
      signals: row.signals,
      occurrences: row.occurrences,
      open: row.open,
      ...(typeof row.lastSeenAt === 'string' ? { lastSeenAt: row.lastSeenAt } : {}),
      byType,
      topAccounts,
    });
  }
  return { windowStart: s.windowStart, generatedAt: s.generatedAt, groups };
}
export function checkedSecuritySignals(
  raw: unknown,
  f: Filters,
  cursor?: string,
): SignalPage | null {
  const page = object(raw);
  if (
    !validFilters(f, cursor) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > 50 ||
    page.totalCount !== null ||
    (page.nextCursor !== null && (!cursorValue(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: SecuritySignal[] = [],
    seenIds = new Set<string>();
  let prior: string | null = null;
  for (const value of page.items as unknown[]) {
    const row = object(value),
      target = targetView(row);
    const first = instant(target?.firstSeenAt),
      last = instant(target?.lastSeenAt),
      triaged = instant(target?.triagedAt);
    const detail = object(row?.detail);
    if (
      !row ||
      !target ||
      !types.has(target.type) ||
      seenIds.has(target.id.toLowerCase()) ||
      !first ||
      !last ||
      last < first ||
      [...target.detector].length > 64 ||
      target.occurrences > 2147483647 ||
      (target.status === 'OPEN'
        ? target.triagedBy != null || target.triagedAt != null
        : !target.triagedBy || !triaged || triaged < first) ||
      (target.triageNote != null && [...target.triageNote].length > 500) ||
      (f.type !== undefined && target.type !== f.type) ||
      (f.status !== 'ALL' && target.status !== f.status) ||
      (f.subjectUserId !== undefined &&
        target.subjectUserId?.toLowerCase() !== f.subjectUserId.toLowerCase()) ||
      // Native score is rounded to hundredths after the exact database filter.
      (f.minScore !== undefined && target.score + 0.0050001 < Number(f.minScore)) ||
      !detail ||
      Object.values(detail).some((v) => typeof v !== 'string')
    )
      return null;
    const key = last.slice(0, 23) + target.id.toLowerCase();
    if (prior !== null && key >= prior) return null;
    prior = key;
    seenIds.add(target.id.toLowerCase());
    // Existing authorized string-map detail only; never project extra raw fields.
    items.push({ ...target, detail: detail as Record<string, string> });
  }
  return { items, nextCursor: page.nextCursor };
}
async function exactRead<T>(
  path: string,
  parse: (raw: unknown, elapsed: number) => T | null,
): Promise<Read<T>> {
  const start = performance.now();
  try {
    const raw = await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' });
    const data = parse(raw, performance.now() - start);
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed security review response. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'Security review data is unavailable. Try again.' };
  }
}
export function readSecuritySummary(window: string): Promise<Read<SecuritySummary>> {
  if (!Object.hasOwn(windowMs, window))
    return Promise.resolve({ status: 'error', message: 'The selected summary window is invalid.' });
  return exactRead(
    '/api/v1/admin/security/summary?' + new URLSearchParams({ window, top: '5' }).toString(),
    (raw, elapsed) => checkedSecuritySummary(raw, window, elapsed),
  );
}
export function readSecuritySignals(f: Filters, cursor?: string): Promise<Read<SignalPage>> {
  if (!validFilters(f, cursor))
    return Promise.resolve({
      status: 'error',
      message: 'The selected signal filters or page cursor are invalid.',
    });
  const query = new URLSearchParams({ limit: '50' });
  for (const [key, value] of Object.entries({
    ...f,
    status: f.status === 'ALL' ? undefined : f.status,
    cursor,
  }))
    if (value !== undefined) query.set(key, value);
  return exactRead('/api/v1/admin/security/signals?' + query.toString(), (raw) =>
    checkedSecuritySignals(raw, f, cursor),
  );
}
