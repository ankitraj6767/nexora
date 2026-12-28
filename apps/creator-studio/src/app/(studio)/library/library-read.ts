import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { MediaLibraryItem, MediaRendition } from '@/lib/types';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import { instantKey } from '../content/scheduled/scheduled-receipt';
import { validScheduledCursor } from '../content/scheduled/scheduled-list';

const LIMIT = 24;
const KINDS = ['IMAGE', 'VIDEO', 'GIF', 'AUDIO', 'DOCUMENT'];
const STATUSES = ['PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'REJECTED'];
const ATTACHMENTS = [
  'POST',
  'COMMENT',
  'MESSAGE',
  'STORY',
  'PROFILE_AVATAR',
  'PROFILE_COVER',
  'PAGE_AVATAR',
  'COMMUNITY_BANNER',
  'VIDEO_CAPTION',
];
function record(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function rendition(raw: unknown, now: number): MediaRendition | null {
  const row = record(raw);
  if (
    !row ||
    typeof row.variant !== 'string' ||
    !/^[A-Z0-9_]+$/.test(row.variant) ||
    typeof row.url !== 'string' ||
    typeof row.expiresAt !== 'string' ||
    !instantKey(row.expiresAt) ||
    Date.parse(row.expiresAt) <= now ||
    (row.width != null && !count(row.width)) ||
    (row.height != null && !count(row.height)) ||
    (row.byteSize != null && !count(row.byteSize)) ||
    (row.contentType != null && typeof row.contentType !== 'string')
  )
    return null;
  try {
    const url = new URL(row.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
      return null;
  } catch {
    return null;
  }
  return {
    variant: row.variant,
    url: row.url,
    expiresAt: row.expiresAt,
    ...(count(row.width) ? { width: row.width } : {}),
    ...(count(row.height) ? { height: row.height } : {}),
    ...(count(row.byteSize) ? { byteSize: row.byteSize } : {}),
    ...(typeof row.contentType === 'string' ? { contentType: row.contentType } : {}),
  };
}
interface LibraryPage {
  items: MediaLibraryItem[];
  nextCursor: string | null;
}
export function checkedLibraryPage(raw: unknown, now = Date.now()): LibraryPage | null {
  const page = record(raw);
  if (
    !Array.isArray(page?.items) ||
    page.items.length > LIMIT ||
    (page.nextCursor != null && !validScheduledCursor(page.nextCursor)) ||
    (page.totalCount != null && (!count(page.totalCount) || page.totalCount < page.items.length))
  )
    return null;
  const items: MediaLibraryItem[] = [];
  const seen = new Set<string>();
  let previousTime: string | null = null,
    previousId: string | null = null;
  for (const value of page.items as unknown[]) {
    const row = record(value),
      media = record(row?.media);
    const attachment = row?.attachedToType;
    if (
      !row ||
      !media ||
      !isUuid(media.id) ||
      seen.has(media.id.toLowerCase()) ||
      typeof media.kind !== 'string' ||
      !KINDS.includes(media.kind) ||
      typeof media.status !== 'string' ||
      !STATUSES.includes(media.status) ||
      !Array.isArray(media.renditions) ||
      (media.status !== 'READY' && media.renditions.length !== 0) ||
      (media.altText != null && typeof media.altText !== 'string') ||
      (media.failureCode != null &&
        (typeof media.failureCode !== 'string' ||
          !['FAILED', 'REJECTED'].includes(media.status))) ||
      (row.byteSize != null && !count(row.byteSize)) ||
      (attachment == null
        ? row.attachedToId != null
        : typeof attachment !== 'string' ||
          !ATTACHMENTS.includes(attachment) ||
          !isUuid(row.attachedToId)) ||
      typeof row.createdAt !== 'string'
    )
      return null;
    const time = instantKey(row.createdAt),
      id = media.id.toLowerCase();
    if (
      time === null ||
      (previousTime !== null &&
        (time > previousTime || (time === previousTime && previousId !== null && id >= previousId)))
    )
      return null;
    seen.add(id);
    previousTime = time;
    previousId = id;
    // The native list is owner-scoped, but a signed rendition is only useful until expiry.
    // Invalid/expired rendition URLs are not rendered; a valid asset and its controls remain.
    const renditions = (media.renditions as unknown[])
      .map((entry) => rendition(entry, now))
      .filter((entry): entry is MediaRendition => entry !== null);
    items.push({
      media: {
        id: media.id,
        kind: media.kind,
        status: media.status,
        renditions,
        ...(typeof media.altText === 'string' ? { altText: media.altText } : {}),
        ...(typeof media.failureCode === 'string' ? { failureCode: media.failureCode } : {}),
      },
      ...(typeof attachment === 'string' && isUuid(row.attachedToId)
        ? { attachedToType: attachment, attachedToId: row.attachedToId }
        : {}),
      ...(count(row.byteSize) ? { byteSize: row.byteSize } : {}),
      createdAt: row.createdAt,
    });
  }
  return { items, nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : null };
}
export type LibraryRead =
  | { status: 'ready'; ownerId: string; page: LibraryPage }
  | { status: 'denied' | 'unavailable'; error: string };
const unavailable: LibraryRead = {
  status: 'unavailable',
  error: 'Your media library could not be confirmed. Try again.',
};
const expired: LibraryRead = {
  status: 'unavailable',
  error: 'This library page is no longer available. Return to the newest files.',
};
export async function readLibrary(cursor: unknown): Promise<LibraryRead> {
  if (cursor != null && !validScheduledCursor(cursor)) return expired;
  const read = { expectedStatus: 200, cache: 'no-store' as const };
  try {
    const ownerId = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!ownerId) return unavailable;
    const query = new URLSearchParams({ limit: String(LIMIT) });
    if (typeof cursor === 'string') query.set('cursor', cursor);
    const page = checkedLibraryPage(
      await api<unknown>(`/api/v1/media/mine?${query.toString()}`, read),
    );
    return page && (page.nextCursor === null || page.nextCursor !== cursor)
      ? { status: 'ready', ownerId, page }
      : unavailable;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden)
        return { status: 'denied', error: 'Your media library is not available to this account.' };
      if (error.code === 'INVALID_CURSOR') return expired;
    }
    return unavailable;
  }
}
