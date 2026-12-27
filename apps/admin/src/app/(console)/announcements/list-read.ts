import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { Announcement, AnnouncementStatus } from '@/lib/types';
import { announcementView } from './receipt';

export const STATUSES: readonly AnnouncementStatus[] = [
  'ACTIVE',
  'SCHEDULED',
  'ENDED',
  'WITHDRAWN',
];
const LIMIT = 50;
type Filters = { status?: AnnouncementStatus; cursor?: string };
type Row = Pick<
  Announcement,
  'id' | 'title' | 'severity' | 'target' | 'status' | 'startsAt' | 'endsAt'
>;
type AnnouncementPage = { items: Row[]; nextCursor: string | null };
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const statusValue = (v: unknown): v is AnnouncementStatus =>
  typeof v === 'string' && (STATUSES as readonly string[]).includes(v);
const cursorValue = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(v);
const valid = (f: Filters) =>
  (f.status === undefined || statusValue(f.status)) &&
  (f.cursor === undefined || cursorValue(f.cursor));
export function announcementFilters(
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
export function checkedAnnouncements(raw: unknown, f: Filters): AnnouncementPage | null {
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
    const a = announcementView(value),
      time = instant(a?.createdAt),
      updated = instant(a?.updatedAt),
      starts = instant(a?.startsAt);
    if (
      !a ||
      time === null ||
      updated === null ||
      updated < time ||
      starts === null ||
      a.title.length > 200 ||
      a.body.length > 2000 ||
      (a.endsAt !== undefined && instant(a.endsAt) === null) ||
      (a.withdrawnAt !== undefined && instant(a.withdrawnAt) === null) ||
      (a.status === 'ENDED' && a.endsAt === undefined) ||
      a.dismissals !== undefined ||
      (f.status !== undefined && a.status !== f.status) ||
      seen.has(a.id.toLowerCase()) ||
      (['platforms', 'countries', 'locales'] as const).some(
        (key) => new Set(a.target[key]).size !== a.target[key].length,
      )
    )
      return null;
    const id = a.id.toLowerCase();
    if (prior && (time > prior.time || (time === prior.time && id >= prior.id))) return null;
    prior = { time, id };
    seen.add(id);
    items.push({
      id: a.id,
      title: a.title,
      severity: a.severity,
      target: a.target,
      status: a.status,
      startsAt: a.startsAt,
      endsAt: a.endsAt,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export async function readAnnouncementList(f: Filters): Promise<Read<AnnouncementPage>> {
  if (!valid(f)) return { status: 'error', message: 'Invalid announcement selection.' };
  const query = new URLSearchParams({ limit: String(LIMIT) });
  if (f.status !== undefined) query.set('status', f.status);
  if (f.cursor !== undefined) query.set('cursor', f.cursor);
  try {
    const data = checkedAnnouncements(
      await api<unknown>('/api/v1/admin/announcements?' + query.toString(), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      f,
    );
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed announcement list. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The announcement list is unavailable. Try again.' };
  }
}
