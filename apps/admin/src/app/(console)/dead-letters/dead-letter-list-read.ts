import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { DeadLetterBreakdown, DeadLetterEntry } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const DEAD_LETTER_STATUSES = ['UNRESOLVED', 'RESOLVED', 'ALL'] as const;
const statuses = new Set<string>(DEAD_LETTER_STATUSES);
const LIMIT = 50;
type Filter = { status: string; eventType?: string; consumer?: string };
type ListPage = { items: DeadLetterEntry[]; nextCursor: string | null };
type Summary = {
  unresolved: number;
  oldestCreatedAt?: string;
  breakdown: DeadLetterBreakdown[];
  note?: string;
};
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const uuid = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && [...v].length <= max;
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
function validFilter(f: Filter, cursor?: string) {
  return (
    statuses.has(f.status) &&
    (f.eventType === undefined || (text(f.eventType, 128) && f.eventType.trim() === f.eventType)) &&
    (f.consumer === undefined || (text(f.consumer, 128) && f.consumer.trim() === f.consumer)) &&
    (cursor === undefined || cursorValue(cursor))
  );
}
export function checkedDeadLetterSummary(raw: unknown): Summary | null {
  const row = object(raw);
  if (
    !row ||
    !count(row.unresolved) ||
    !Array.isArray(row.breakdown) ||
    !Array.isArray(row.entries) ||
    row.entries.length > 20 ||
    (row.oldestCreatedAt != null && !instant(row.oldestCreatedAt)) ||
    (row.note != null && typeof row.note !== 'string')
  )
    return null;
  const breakdown: DeadLetterBreakdown[] = [],
    seen = new Set<string>();
  let prior: number | null = null;
  for (const value of row.breakdown as unknown[]) {
    const r = object(value);
    if (
      !r ||
      !text(r.eventType, 128) ||
      (r.consumerName != null && !text(r.consumerName, 128)) ||
      !count(r.count) ||
      r.count === 0 ||
      (prior !== null && r.count > prior)
    )
      return null;
    const key = JSON.stringify([r.eventType, r.consumerName ?? null]);
    if (seen.has(key)) return null;
    seen.add(key);
    prior = r.count;
    breakdown.push({
      eventType: r.eventType,
      ...(typeof r.consumerName === 'string' ? { consumerName: r.consumerName } : {}),
      count: r.count,
    });
  }
  // The native summary count, oldest and breakdown are separate queries and need not be a single snapshot.
  // The unused sample entries are not forwarded; no payload or additional entry metadata is shown.
  return {
    unresolved: row.unresolved,
    breakdown,
    ...(typeof row.oldestCreatedAt === 'string' ? { oldestCreatedAt: row.oldestCreatedAt } : {}),
    ...(typeof row.note === 'string' ? { note: row.note } : {}),
  };
}
export function checkedDeadLetterList(raw: unknown, f: Filter, cursor?: string): ListPage | null {
  const page = object(raw);
  if (
    !validFilter(f, cursor) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    page.totalCount !== null ||
    (page.nextCursor !== null && (!cursorValue(page.nextCursor) || page.nextCursor === cursor))
  )
    return null;
  const rows: DeadLetterEntry[] = [],
    seen = new Set<string>();
  let prior: string | null = null;
  for (const value of page.items as unknown[]) {
    const r = object(value),
      at = instant(r?.createdAt),
      resolved = instant(r?.resolvedAt);
    if (
      !r ||
      !uuid(r.id) ||
      seen.has(r.id.toLowerCase()) ||
      !uuid(r.originalEventId) ||
      !uuid(r.aggregateId) ||
      !text(r.eventType, 128) ||
      !text(r.aggregateType, 64) ||
      (r.consumerName != null && !text(r.consumerName, 128)) ||
      (r.error != null && typeof r.error !== 'string') ||
      !count(r.attempts) ||
      r.attempts > 32767 ||
      !at ||
      typeof r.createdAt !== 'string' ||
      (r.resolvedAt != null && (!resolved || resolved < at || !uuid(r.resolvedBy))) ||
      (r.resolvedAt == null && r.resolvedBy != null) ||
      (r.resolutionNote != null &&
        (typeof r.resolutionNote !== 'string' || [...r.resolutionNote].length > 1000)) ||
      (f.status === 'RESOLVED' && !resolved) ||
      (f.status === 'UNRESOLVED' && resolved !== null) ||
      (f.eventType !== undefined && r.eventType !== f.eventType) ||
      (f.consumer !== undefined && r.consumerName !== f.consumer)
    )
      return null;
    // Store cursor uses milliseconds then UUID.
    const key = at.slice(0, 23) + r.id.toLowerCase();
    if (prior !== null && key >= prior) return null;
    prior = key;
    seen.add(r.id.toLowerCase());
    rows.push({
      id: r.id,
      originalEventId: r.originalEventId,
      eventType: r.eventType,
      aggregateType: r.aggregateType,
      aggregateId: r.aggregateId,
      ...(typeof r.consumerName === 'string' ? { consumerName: r.consumerName } : {}),
      ...(typeof r.error === 'string' ? { error: r.error } : {}),
      attempts: r.attempts,
      createdAt: r.createdAt,
      ...(typeof r.resolvedAt === 'string' ? { resolvedAt: r.resolvedAt } : {}),
      ...(uuid(r.resolvedBy) ? { resolvedBy: r.resolvedBy } : {}),
      ...(typeof r.resolutionNote === 'string' ? { resolutionNote: r.resolutionNote } : {}),
    });
  }
  return { items: rows, nextCursor: page.nextCursor };
}
async function exactRead<T>(path: string, parse: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const data = parse(await api<unknown>(path, { expectedStatus: 200, cache: 'no-store' }));
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed dead-letter response. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The dead-letter data is unavailable. Try again.' };
  }
}
export function readDeadLetterSummary(): Promise<Read<Summary>> {
  return exactRead('/api/v1/admin/dead-letters/summary', checkedDeadLetterSummary);
}
export function readDeadLetterList(f: Filter, cursor?: string): Promise<Read<ListPage>> {
  if (!validFilter(f, cursor))
    return Promise.resolve({
      status: 'error',
      message: 'The selected dead-letter filters or page cursor are invalid.',
    });
  const query = new URLSearchParams({ limit: String(LIMIT), status: f.status });
  for (const [key, value] of Object.entries({
    eventType: f.eventType,
    consumer: f.consumer,
    cursor,
  }))
    if (value !== undefined) query.set(key, value);
  return exactRead('/api/v1/admin/dead-letters?' + query.toString(), (raw) =>
    checkedDeadLetterList(raw, f, cursor),
  );
}
