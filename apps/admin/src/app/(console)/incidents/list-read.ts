import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { Incident, IncidentStatus } from '@/lib/types';
import { incidentView } from './receipt';

export const FILTERS = [
  { value: 'UNRESOLVED', label: 'Unresolved' },
  { value: 'OPEN', label: 'Open' },
  { value: 'MITIGATED', label: 'Mitigated' },
  { value: 'RESOLVED', label: 'Resolved' },
] as const;
type FilterStatus = IncidentStatus | 'UNRESOLVED';
type Filters = { status?: FilterStatus; cursor?: string };
type Row = Pick<
  Incident,
  'id' | 'title' | 'severity' | 'status' | 'startedAt' | 'resolvedAt' | 'runbookId'
>;
type IncidentPage = { items: Row[]; nextCursor: string | null };
const LIMIT = 50;
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const statusValue = (v: unknown): v is FilterStatus =>
  typeof v === 'string' && FILTERS.some((f) => f.value === v);
const cursorValue = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(v);
const valid = (f: Filters) =>
  (f.status === undefined || statusValue(f.status)) &&
  (f.cursor === undefined || cursorValue(f.cursor));
export function incidentFilters(
  raw: Record<string, string | string[] | undefined>,
): Filters | null {
  const status = raw.status === '' ? undefined : raw.status;
  if (
    (status !== undefined && !statusValue(status)) ||
    (raw.cursor !== undefined && !cursorValue(raw.cursor))
  )
    return null;
  return { status, cursor: raw.cursor };
}
const instant = (raw: unknown): number | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw),
    t = Date.parse(raw);
  return m && Number.isFinite(t) && new Date(t).toISOString().slice(0, 19) === m[1] ? t : null;
};
export function checkedIncidents(raw: unknown, f: Filters): IncidentPage | null {
  const page = object(raw);
  if (
    !valid(f) ||
    page?.totalCount !== null ||
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    (page.nextCursor !== null && (!cursorValue(page.nextCursor) || page.nextCursor === f.cursor))
  )
    return null;
  const items: Row[] = [],
    seen = new Set<string>();
  let prior: { time: number; id: string } | null = null;
  for (const value of page.items as unknown[]) {
    const i = incidentView(value),
      time = instant(i?.startedAt),
      created = instant(i?.createdAt),
      updated = instant(i?.updatedAt);
    if (
      !i ||
      time === null ||
      created === null ||
      updated === null ||
      updated < created ||
      i.title.length > 200 ||
      (i.summary !== null && i.summary.length > 4000) ||
      (i.mitigatedAt !== null && instant(i.mitigatedAt) === null) ||
      (i.resolvedAt !== null && instant(i.resolvedAt) === null) ||
      (f.status === 'UNRESOLVED'
        ? i.status === 'RESOLVED'
        : f.status !== undefined && i.status !== f.status) ||
      seen.has(i.id.toLowerCase())
    )
      return null;
    const id = i.id.toLowerCase();
    if (prior && (time > prior.time || (time === prior.time && id >= prior.id))) return null;
    prior = { time, id };
    seen.add(id);
    items.push({
      id: i.id,
      title: i.title,
      severity: i.severity,
      status: i.status,
      startedAt: i.startedAt,
      resolvedAt: i.resolvedAt,
      runbookId: i.runbookId,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readIncidents(f: Filters): Promise<Read<IncidentPage>> {
  if (!valid(f)) return { status: 'error', message: 'Invalid incident selection.' };
  const query = new URLSearchParams({ limit: String(LIMIT) });
  if (f.status !== undefined) query.set('status', f.status);
  if (f.cursor !== undefined) query.set('cursor', f.cursor);
  try {
    const data = checkedIncidents(
      await api<unknown>('/api/v1/admin/incidents?' + query.toString(), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      f,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed incident list. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The incident list is unavailable. Try again.' };
  }
}
