import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Audience } from '@/lib/types';
import { readPostMediaSummary } from '@/lib/post-media-summary';
import { readPostPrivacyLabel } from '../post-privacy-read';
import { readPlaceLabel } from '../place-read';
import { ownAuthorId, isUuid } from '../post-receipt';
import { currentOwnedSchedule, instantKey } from './scheduled-receipt';
const LIMIT = 20;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
export function validScheduledCursor(raw: unknown): raw is string {
  return (
    typeof raw === 'string' && raw.length > 0 && raw.length <= 2048 && /^[A-Za-z0-9_-]+$/.test(raw)
  );
}
interface ScheduleRow {
  postId: string;
  audience: Audience;
  scheduledFor: string;
  body: string;
  privacyLabel: string;
  mediaLabel: string;
  placeLabel?: string;
}
interface SchedulePage {
  items: ScheduleRow[];
  nextCursor: string | null;
}
export function checkedScheduledPage(raw: unknown, owner: string): SchedulePage | null {
  const p = object(raw);
  if (
    !isUuid(owner) ||
    !Array.isArray(p?.items) ||
    p.items.length > LIMIT ||
    (p.nextCursor != null && !validScheduledCursor(p.nextCursor)) ||
    (p.totalCount != null &&
      (typeof p.totalCount !== 'number' ||
        !Number.isSafeInteger(p.totalCount) ||
        p.totalCount < p.items.length))
  )
    return null;
  const items: ScheduleRow[] = [];
  const seen = new Set<string>();
  let previousTime: string | null = null,
    previousId: string | null = null;
  for (const value of p.items as unknown[]) {
    const row = object(value);
    if (
      !isUuid(row?.id) ||
      seen.has(row.id.toLowerCase()) ||
      (row.body != null && typeof row.body !== 'string')
    )
      return null;
    const current = currentOwnedSchedule(row, row.id, owner);
    if (!current) return null;
    const key = instantKey(current.scheduledFor);
    const id = current.postId.toLowerCase();
    if (
      key === null ||
      (previousTime !== null &&
        (key < previousTime || (key === previousTime && previousId !== null && id <= previousId)))
    )
      return null;
    seen.add(id);
    previousTime = key;
    previousId = id;
    const placeLabel = readPlaceLabel(row.location);
    items.push({
      postId: current.postId,
      audience: current.audience,
      scheduledFor: current.scheduledFor,
      body: typeof row.body === 'string' ? row.body : '',
      privacyLabel: readPostPrivacyLabel(row),
      mediaLabel: readPostMediaSummary(row.media),
      ...(placeLabel ? { placeLabel } : {}),
    });
  }
  return { items, nextCursor: typeof p.nextCursor === 'string' ? p.nextCursor : null };
}
export type ScheduledListRead =
  | { status: 'ready'; ownerId: string; page: SchedulePage }
  | { status: 'denied' | 'unavailable'; error: string };
const unavailable: ScheduledListRead = {
  status: 'unavailable',
  error: 'Your scheduled posts could not be confirmed. Try again.',
};
export async function readScheduledList(cursor: unknown): Promise<ScheduledListRead> {
  if (cursor !== undefined && cursor !== null && !validScheduledCursor(cursor))
    return {
      status: 'unavailable',
      error: 'This scheduled page is no longer available. Return to the first page.',
    };
  const read = { expectedStatus: 200, cache: 'no-store' as const };
  try {
    const owner = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!owner) return unavailable;
    const query = new URLSearchParams({ limit: String(LIMIT) });
    if (typeof cursor === 'string') query.set('cursor', cursor);
    const page = checkedScheduledPage(
      await api<unknown>(`/api/v1/posts/scheduled?${query.toString()}`, read),
      owner,
    );
    return page && (page.nextCursor === null || page.nextCursor !== cursor)
      ? { status: 'ready', ownerId: owner, page }
      : unavailable;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden)
        return { status: 'denied', error: 'Scheduled posts are not available to this account.' };
      if (error.code === 'INVALID_CURSOR')
        return {
          status: 'unavailable',
          error: 'This scheduled page is no longer available. Return to the first page.',
        };
    }
    return unavailable;
  }
}
