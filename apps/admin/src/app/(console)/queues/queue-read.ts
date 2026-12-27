import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import { LIST_TARGET_TYPES, type QueueSummary, type ReasonOption } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const PAGE_SIZE = 25;
const QUEUES = new Set([
  'SEV_CRITICAL',
  'MINOR_SAFETY',
  'SEV_HIGH',
  'SEV_STANDARD',
  'SEV_LOW',
  'COMMUNITY_ESCALATION',
  'ACCOUNT_SECURITY',
  'LEGAL_ORDERS',
  'IP_LEGAL',
  'LOW_CREDIBILITY',
  'APPEALS',
  'QUALITY_SAMPLE',
]);
const REASONS = new Set([
  'CHILD_SAFETY',
  'TERRORISM_OR_VIOLENT_EXTREMISM',
  'NON_CONSENSUAL_INTIMATE_IMAGERY',
  'VIOLENT_THREAT',
  'HUMAN_EXPLOITATION',
  'SELF_HARM_OR_SUICIDE',
  'UNDERAGE_USER',
  'HATE_SPEECH',
  'HARASSMENT_OR_BULLYING',
  'GRAPHIC_VIOLENCE',
  'SEXUAL_SOLICITATION',
  'MALWARE_OR_PHISHING_LINK',
  'SCAM_OR_FRAUD',
  'PRIVACY_VIOLATION',
  'ACCOUNT_COMPROMISED',
  'COORDINATED_INAUTHENTIC_BEHAVIOUR',
  'HARASSMENT_BRIGADING',
  'HARASSMENT_BLOCK_EVASION',
  'LEGAL_REMOVAL_REQUEST',
  'ADULT_SEXUAL_CONTENT',
  'REGULATED_GOODS',
  'IMPERSONATION',
  'ANIMAL_ABUSE',
  'EATING_DISORDER_PROMOTION',
  'MISINFORMATION_HARMFUL',
  'CIVIC_INTEGRITY',
  'PLATFORM_MANIPULATION',
  'INTELLECTUAL_PROPERTY',
  'SPAM',
  'FAKE_ENGAGEMENT',
  'SOMETHING_ELSE',
  'OFF_TOPIC_OR_COMMUNITY_RULE',
]);
const TARGETS = new Set<string>(LIST_TARGET_TYPES);
const NATIVE_READ = { expectedStatus: 200, cache: 'no-store' } as const;
const object = (raw: unknown): Record<string, unknown> | null =>
  raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
const count = (raw: unknown): raw is number =>
  typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
const category = (raw: unknown): raw is string =>
  typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,47}$/.test(raw);
const uuid = (raw: unknown): raw is string => typeof raw === 'string' && isUuid(raw);
const instant = (raw: unknown): raw is string =>
  typeof raw === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
  Number.isFinite(Date.parse(raw)) &&
  new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19);
const instantKey = (iso: string) =>
  iso.slice(0, 19) + '.' + iso.slice(19, -1).replace(/^\./, '').padEnd(9, '0');

export async function readQueueSection<T>(
  path: string,
  parse: (raw: unknown) => T | null,
): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, NATIVE_READ));
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed queue read. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      const detail = error.fieldErrors.map((field) => field.message).join(' ');
      return {
        status: 'error',
        message: detail ? error.message + ' ' + detail : error.message,
        requestId: error.requestId,
      };
    }
    return { status: 'error', message: 'We could not reach the API. Try again.' };
  }
}

export function checkedQueues(raw: unknown): QueueSummary[] | null {
  if (!Array.isArray(raw) || raw.length > QUEUES.size) return null;
  const seen = new Set<string>();
  const rows: QueueSummary[] = [];
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      typeof row.queueName !== 'string' ||
      !QUEUES.has(row.queueName) ||
      seen.has(row.queueName) ||
      !count(row.depth) ||
      !count(row.overdue) ||
      row.overdue > row.depth ||
      !count(row.hourlyCeiling) ||
      row.hourlyCeiling === 0
    )
      return null;
    seen.add(row.queueName);
    rows.push({
      queueName: row.queueName,
      depth: row.depth,
      overdue: row.overdue,
      hourlyCeiling: row.hourlyCeiling,
    });
  }
  return rows;
}
/** The dashboard reports only the visible reviewer-scoped totals. Reject overflow, not round. */
export function checkedQueueTotals(
  raw: unknown,
): { rows: QueueSummary[]; openCases: number; overdueCases: number } | null {
  const rows = checkedQueues(raw);
  if (rows === null) return null;
  let openCases = 0;
  let overdueCases = 0;
  for (const row of rows) {
    openCases += row.depth;
    overdueCases += row.overdue;
    if (!count(openCases) || !count(overdueCases)) return null;
  }
  return { rows, openCases, overdueCases };
}
export interface VisibleCase {
  caseId: string;
  reason: string;
  severity: number;
  queueName: string;
  escalated: boolean;
  status: string;
  targetType: string | null;
  distinctReporters: number;
  slaDeadline: string;
}
export type Filters = {
  severity?: string;
  reason?: string;
  target?: string;
  language?: string;
  country?: string;
  only?: string;
};
export function checkedCases(
  raw: unknown,
  queue?: string,
  filters: Filters = {},
): VisibleCase[] | null {
  if (!Array.isArray(raw) || (queue !== undefined && raw.length > PAGE_SIZE)) return null;
  const seen = new Set<string>(),
    rows: VisibleCase[] = [];
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !uuid(row.caseId) ||
      seen.has(row.caseId.toLowerCase()) ||
      typeof row.queueName !== 'string' ||
      !QUEUES.has(row.queueName) ||
      (queue !== undefined
        ? row.queueName !== queue || (row.status !== 'OPEN' && row.status !== 'REOPENED')
        : row.status !== 'IN_REVIEW') ||
      !category(row.reason) ||
      !count(row.severity) ||
      row.severity < 1 ||
      row.severity > 5 ||
      !count(row.priorityScore) ||
      row.priorityScore > 100 ||
      !count(row.distinctReporters) ||
      typeof row.escalated !== 'boolean' ||
      typeof row.overdue !== 'boolean' ||
      !instant(row.createdAt) ||
      !instant(row.slaDeadline) ||
      instantKey(row.slaDeadline) < instantKey(row.createdAt) ||
      (row.targetType == null
        ? row.targetId != null
        : typeof row.targetType !== 'string' ||
          !TARGETS.has(row.targetType) ||
          !uuid(row.targetId)) ||
      (filters.severity?.trim() && row.severity < Number(filters.severity)) ||
      (filters.reason?.trim() && row.reason !== filters.reason.trim().toUpperCase()) ||
      (filters.target?.trim() &&
        row.targetType !==
          (filters.target.trim().toUpperCase() === 'USER'
            ? 'PROFILE'
            : filters.target.trim().toUpperCase())) ||
      (filters.only === 'OVERDUE' && !row.overdue)
    )
      return null;
    // ESCALATED may be selected by an escalation note even when the immediate flag is false.
    seen.add(row.caseId.toLowerCase());
    rows.push({
      caseId: row.caseId,
      queueName: row.queueName,
      reason: row.reason,
      severity: row.severity,
      escalated: row.escalated,
      status: row.status as string,
      targetType: (row.targetType as string | null) ?? null,
      distinctReporters: row.distinctReporters,
      slaDeadline: row.slaDeadline,
    });
  }
  return rows;
}
export function checkedPage(
  raw: unknown,
  queue: string,
  filters: Filters,
  cursor?: string,
): { items: VisibleCase[]; nextCursor: string | null } | null {
  const page = object(raw);
  if (
    !page ||
    !QUEUES.has(queue) ||
    (page.nextCursor !== null &&
      (typeof page.nextCursor !== 'string' ||
        !/^[A-Za-z0-9_-]{1,2048}$/.test(page.nextCursor) ||
        page.nextCursor === cursor))
  )
    return null;
  const items = checkedCases(page.items, queue, filters);
  if (
    !items ||
    (page.totalCount !== null && (!count(page.totalCount) || page.totalCount < items.length))
  )
    return null;
  return { items, nextCursor: page.nextCursor };
}
export function checkedReasons(raw: unknown): ReasonOption[] | null {
  if (!Array.isArray(raw) || raw.length !== REASONS.size) return null;
  const seen = new Set<string>(),
    rows: ReasonOption[] = [];
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !category(row.reason) ||
      !REASONS.has(row.reason) ||
      seen.has(row.reason) ||
      row.isCatchAll !== (row.reason === 'SOMETHING_ELSE')
    )
      return null;
    seen.add(row.reason);
    rows.push({ reason: row.reason, isCatchAll: row.isCatchAll });
  }
  return rows;
}
