import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import { CASE_STATUSES, LIST_TARGET_TYPES } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const CASE_BROWSE_LIMIT = 50;
export const TARGET_CASE_BROWSE_LIMIT = 25;
type BrowseLimit = typeof CASE_BROWSE_LIMIT | typeof TARGET_CASE_BROWSE_LIMIT;
const statuses = new Set<string>(CASE_STATUSES);
const filtersTargets = new Set<string>(LIST_TARGET_TYPES);
const visibleTargets = new Set<string>([...LIST_TARGET_TYPES, 'CONVERSATION']);
type Filters = {
  status?: string;
  reason?: string;
  targetType?: string;
  targetId?: string;
  subjectUserId?: string;
};
export type CaseBrowseRow = {
  caseId: string;
  reason: string;
  severity: number;
  queueName: string;
  status: string;
  targetType: string | null;
  escalated: boolean;
  overdue: boolean;
  createdAt: string;
  slaDeadline: string;
  distinctReporters: number;
};
type CasePage = { items: CaseBrowseRow[]; nextCursor: string | null };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const category = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Z][A-Z0-9_]*$/.test(v);
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647;
const cursorValue = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(v);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
function validFilters(f: Filters, cursor?: string) {
  return (
    (f.status === undefined || statuses.has(f.status)) &&
    (f.reason === undefined || category(f.reason, 48)) &&
    (f.targetType === undefined || filtersTargets.has(f.targetType)) &&
    (f.targetId === undefined || (f.targetType !== undefined && uuid(f.targetId))) &&
    (f.subjectUserId === undefined || uuid(f.subjectUserId)) &&
    (cursor === undefined || cursorValue(cursor))
  );
}
export function checkedCaseBrowse(
  raw: unknown,
  f: Filters,
  cursor?: string,
  limit: BrowseLimit = CASE_BROWSE_LIMIT,
): CasePage | null {
  const page = object(raw);
  if (
    !validFilters(f, cursor) ||
    (limit !== CASE_BROWSE_LIMIT && limit !== TARGET_CASE_BROWSE_LIMIT) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > limit ||
    page.totalCount !== null ||
    (page.nextCursor !== null && (!cursorValue(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: CaseBrowseRow[] = [],
    seen = new Set<string>();
  let previous: string | null = null;
  for (const value of page.items as unknown[]) {
    const r = object(value),
      created = instant(r?.createdAt),
      due = instant(r?.slaDeadline);
    if (
      !r ||
      !uuid(r.caseId) ||
      seen.has(r.caseId.toLowerCase()) ||
      !category(r.reason, 48) ||
      !category(r.queueName, 48) ||
      typeof r.status !== 'string' ||
      !statuses.has(r.status) ||
      !count(r.severity) ||
      r.severity < 1 ||
      r.severity > 5 ||
      !count(r.distinctReporters) ||
      !count(r.priorityScore) ||
      r.priorityScore > 100 ||
      typeof r.escalated !== 'boolean' ||
      typeof r.overdue !== 'boolean' ||
      !created ||
      !due ||
      due < created ||
      typeof r.createdAt !== 'string' ||
      typeof r.slaDeadline !== 'string' ||
      (r.targetType == null
        ? r.targetId != null
        : typeof r.targetType !== 'string' ||
          !visibleTargets.has(r.targetType) ||
          !uuid(r.targetId)) ||
      (f.status !== undefined && r.status !== f.status) ||
      (f.reason !== undefined && r.reason !== f.reason) ||
      (f.targetType !== undefined && r.targetType !== f.targetType) ||
      (f.targetId !== undefined &&
        (!uuid(r.targetId) || r.targetId.toLowerCase() !== f.targetId.toLowerCase()))
    )
      return null;
    const key = created + r.caseId.toLowerCase();
    if (previous !== null && key >= previous) return null;
    previous = key;
    seen.add(r.caseId.toLowerCase());
    // Subject filtering is bound by the native viewer/filter cursor; the summary deliberately doesn't
    // echo a subject user ID. Don't infer one or expose the target ID or any raw fields.
    items.push({
      caseId: r.caseId,
      reason: r.reason,
      severity: r.severity,
      queueName: r.queueName,
      status: r.status,
      targetType: typeof r.targetType === 'string' ? r.targetType : null,
      escalated: r.escalated,
      overdue: r.overdue,
      createdAt: r.createdAt,
      slaDeadline: r.slaDeadline,
      distinctReporters: r.distinctReporters,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readCaseBrowse(
  f: Filters,
  cursor?: string,
  limit: BrowseLimit = CASE_BROWSE_LIMIT,
): Promise<Read<CasePage>> {
  if (
    !validFilters(f, cursor) ||
    (limit !== CASE_BROWSE_LIMIT && limit !== TARGET_CASE_BROWSE_LIMIT)
  )
    return {
      status: 'error',
      message:
        'The selected case filters or page cursor are invalid. A target id requires a target type.',
    };
  const query = new URLSearchParams({ limit: String(limit) });
  for (const [key, value] of Object.entries({ ...f, cursor }))
    if (value !== undefined) query.set(key, value);
  try {
    const data = checkedCaseBrowse(
      await api<unknown>('/api/v1/moderation/cases?' + query.toString(), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      f,
      cursor,
      limit,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed case page. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The case browser is unavailable. Try again.' };
  }
}
