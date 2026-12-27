import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import { CASE_STATUSES, LIST_TARGET_TYPES, REPORT_STATUSES, type ReportView } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const REPORT_PAGE_SIZE = 50;
export const ACCOUNT_REPORT_PAGE_SIZE = 25;
const statuses = new Set<string>(REPORT_STATUSES),
  caseStatuses = new Set<string>(CASE_STATUSES);
// The active filter vocabulary is closed; keep the historical conversation target readable
// as metadata only, without a link to content lookup or inventing a filter for it.
const targets = new Set<string>([...LIST_TARGET_TYPES, 'CONVERSATION']);
const native = { expectedStatus: 200, cache: 'no-store' } as const;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function uuid(raw: unknown): raw is string {
  return typeof raw === 'string' && isUuid(raw);
}
function instant(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function normal(raw?: string): string | undefined {
  const value = raw?.trim().toUpperCase();
  return value === '' ? undefined : value;
}
export interface ReportFilters {
  status?: string;
  reason?: string;
  targetType?: string;
  subjectUserId?: string;
}
export function checkedReports(
  raw: unknown,
  filters: ReportFilters,
  cursor?: string,
  pageSize = REPORT_PAGE_SIZE,
): { items: ReportView[]; nextCursor: string | null } | null {
  const page = object(raw);
  if (
    !page ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > REPORT_PAGE_SIZE ||
    (filters.subjectUserId !== undefined && !uuid(filters.subjectUserId)) ||
    !Array.isArray(page.items) ||
    page.items.length > pageSize ||
    (page.nextCursor !== null &&
      (typeof page.nextCursor !== 'string' ||
        !/^[A-Za-z0-9_-]{1,2048}$/.test(page.nextCursor) ||
        page.nextCursor === cursor)) ||
    (page.totalCount !== null && (!count(page.totalCount) || page.totalCount < page.items.length))
  )
    return null;
  const seen = new Set<string>(),
    items: ReportView[] = [];
  let previous: string | null = null;
  const status = normal(filters.status),
    reason = normal(filters.reason),
    target = normal(filters.targetType) === 'USER' ? 'PROFILE' : normal(filters.targetType);
  for (const value of page.items as unknown[]) {
    const row = object(value),
      created = instant(row?.createdAt),
      withdrawnAt = instant(row?.withdrawnAt);
    if (
      !row ||
      !uuid(row.reportId) ||
      seen.has(row.reportId.toLowerCase()) ||
      !uuid(row.targetId) ||
      !uuid(row.caseId) ||
      (row.subjectUserId != null && !uuid(row.subjectUserId)) ||
      (filters.subjectUserId !== undefined &&
        (!uuid(row.subjectUserId) ||
          row.subjectUserId.toLowerCase() !== filters.subjectUserId.toLowerCase())) ||
      typeof row.reason !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,47}$/.test(row.reason) ||
      typeof row.targetType !== 'string' ||
      !targets.has(row.targetType) ||
      typeof row.status !== 'string' ||
      !statuses.has(row.status) ||
      typeof row.caseStatus !== 'string' ||
      !caseStatuses.has(row.caseStatus) ||
      typeof row.withdrawn !== 'boolean' ||
      !created ||
      typeof row.createdAt !== 'string' ||
      (row.withdrawn
        ? row.status !== 'WITHDRAWN' || !withdrawnAt || withdrawnAt < created
        : row.status !== row.caseStatus || row.withdrawnAt != null) ||
      (status && row.status !== status) ||
      (reason && row.reason !== reason) ||
      (target && row.targetType !== target)
    )
      return null;
    const key = created + row.reportId.toLowerCase();
    if (previous !== null && key >= previous) return null;
    previous = key;
    seen.add(row.reportId.toLowerCase());
    // Whitelist only the documented metadata. A surplus reporter identity/text field must never be returned by this adapter.
    items.push({
      reportId: row.reportId,
      reason: row.reason,
      targetType: row.targetType,
      targetId: row.targetId,
      ...(uuid(row.subjectUserId) ? { subjectUserId: row.subjectUserId } : {}),
      caseId: row.caseId,
      status: row.status,
      caseStatus: row.caseStatus,
      withdrawn: row.withdrawn,
      ...(typeof row.withdrawnAt === 'string' ? { withdrawnAt: row.withdrawnAt } : {}),
      createdAt: row.createdAt,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readReportSection<T>(
  path: string,
  parse: (raw: unknown) => T | null,
): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, native));
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed report read. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      const fields = error.fieldErrors.map((field) => field.message).join(' ');
      return {
        status: 'error',
        message: fields ? error.message + ' ' + fields : error.message,
        requestId: error.requestId,
      };
    }
    return { status: 'error', message: 'We could not reach the API. Try again.' };
  }
}

/** Explicit audited read of the selected account's reports; no reporter identity or body. */
export function readAccountReports(
  subjectUserId: string,
  cursor?: string,
): Promise<Read<{ items: ReportView[]; nextCursor: string | null }>> {
  if (!uuid(subjectUserId))
    return Promise.resolve({ status: 'error', message: 'The selected account is not confirmed.' });
  const query = new URLSearchParams({ subjectUserId, limit: String(ACCOUNT_REPORT_PAGE_SIZE) });
  if (cursor !== undefined) query.set('cursor', cursor);
  return readReportSection(`/api/v1/moderation/reports?${query.toString()}`, (raw) =>
    checkedReports(raw, { subjectUserId }, cursor, ACCOUNT_REPORT_PAGE_SIZE),
  );
}
