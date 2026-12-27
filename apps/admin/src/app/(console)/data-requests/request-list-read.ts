import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { DataRequest, DataRequestStatus, DataRequestType } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { requestView } from './request-receipt';

export const REQUEST_TYPES: readonly DataRequestType[] = [
  'EXPORT',
  'DELETION',
  'CORRECTION',
  'RESTRICTION',
  'OBJECTION',
];
export const REQUEST_STATUSES: readonly DataRequestStatus[] = [
  'RECEIVED',
  'VERIFIED',
  'IN_PROGRESS',
  'COMPLETED',
  'PARTIALLY_FULFILLED',
  'REJECTED',
  'CANCELLED',
];
const types = new Set<string>(REQUEST_TYPES);
const statuses = new Set<string>(REQUEST_STATUSES);
const LIMIT = 50;
type Filters = { type?: string; status?: string; userId?: string };
type RequestPage = { items: DataRequest[]; nextCursor: string | null };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const validCursor = (v: unknown): v is string =>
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
    (f.type === undefined || types.has(f.type)) &&
    (f.status === undefined || statuses.has(f.status)) &&
    (f.userId === undefined || isUuid(f.userId)) &&
    (cursor === undefined || validCursor(cursor))
  );
}

export function checkedRequestList(
  raw: unknown,
  filters: Filters,
  cursor?: string,
): RequestPage | null {
  const page = object(raw);
  if (
    !validFilters(filters, cursor) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    page.totalCount !== null ||
    (page.nextCursor !== null && (!validCursor(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const items: DataRequest[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of page.items as unknown[]) {
    const r = requestView(value);
    if (!r) return null;
    const at = instant(r.createdAt);
    const grace = instant(r.graceEndsAt),
      started = instant(r.startedAt),
      completed = instant(r.completedAt),
      expires = instant(r.exportExpiresAt);
    const cancellable =
      r.type !== 'DELETION' && (r.status === 'RECEIVED' || r.status === 'VERIFIED');
    // Time-derived permissions are evaluated by the server, not the browser clock.
    if (
      !at ||
      seen.has(r.id.toLowerCase()) ||
      (filters.type !== undefined && r.type !== filters.type) ||
      (filters.status !== undefined && r.status !== filters.status) ||
      (filters.userId !== undefined && r.userId.toLowerCase() !== filters.userId.toLowerCase()) ||
      (r.graceEndsAt != null && (!grace || grace < at)) ||
      (r.startedAt != null && (!started || started < at)) ||
      (r.completedAt != null && (!completed || completed < at)) ||
      (r.exportExpiresAt != null && (!expires || expires < at)) ||
      (r.failureReason != null && [...r.failureReason].length > 500) ||
      r.canCancel !== cancellable ||
      (r.canExpedite && (r.type !== 'DELETION' || r.status !== 'VERIFIED' || !grace)) ||
      (r.status === 'REJECTED' && !r.canRerun) ||
      (r.canRerun && r.status !== 'REJECTED' && (r.status !== 'IN_PROGRESS' || !started)) ||
      (r.exportAvailable && (r.type !== 'EXPORT' || !expires))
    )
      return null;
    // DataRequestAdminStore orders the timestamp truncated to milliseconds, then UUID.
    const key = at.slice(0, 23) + r.id.toLowerCase();
    if (prior !== null && key >= prior) return null;
    prior = key;
    seen.add(r.id.toLowerCase());
    // Keep exact existing lifecycle metadata, never object keys, archive data or extra payload.
    items.push({
      id: r.id,
      userId: r.userId,
      type: r.type,
      status: r.status,
      createdAt: r.createdAt,
      ...(r.graceEndsAt != null ? { graceEndsAt: r.graceEndsAt } : {}),
      ...(r.startedAt != null ? { startedAt: r.startedAt } : {}),
      ...(r.completedAt != null ? { completedAt: r.completedAt } : {}),
      ...(r.exportExpiresAt != null ? { exportExpiresAt: r.exportExpiresAt } : {}),
      ...(r.failureReason != null ? { failureReason: r.failureReason } : {}),
      exportAvailable: r.exportAvailable,
      canCancel: r.canCancel,
      canExpedite: r.canExpedite,
      canRerun: r.canRerun,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readRequestList(
  filters: Filters,
  cursor?: string,
): Promise<Read<RequestPage>> {
  if (!validFilters(filters, cursor))
    return { status: 'error', message: 'The selected request filters or page cursor are invalid.' };
  const query = new URLSearchParams({ limit: String(LIMIT) });
  for (const [key, value] of Object.entries({ ...filters, cursor }))
    if (value !== undefined) query.set(key, value);
  try {
    const data = checkedRequestList(
      await api<unknown>('/api/v1/admin/data-requests?' + query.toString(), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      filters,
      cursor,
    );
    return data
      ? { status: 'ok', data }
      : { status: 'error', message: 'The server returned an unconfirmed request page. Try again.' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The request list is unavailable. Try again.' };
  }
}
