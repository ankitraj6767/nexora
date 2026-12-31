import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid, ownAuthorId } from '../post-receipt';
import { instantKey } from '../scheduled/scheduled-receipt';

const LIMIT = 30;
const READ = { expectedStatus: 200, cache: 'no-store' } as const;

type StoryKind = 'TEXT' | 'PHOTO' | 'VIDEO';
type StoryAudience = 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'CLOSE_FRIENDS';
export type StoryHistoryRow = {
  id: string;
  kind: StoryKind;
  audience: StoryAudience;
  body: string | null;
  createdAt: string;
  expiresAt: string;
  archivedAt: string | null;
  viewCount: number;
  reactionCount: number;
};
type StoryHistoryPage = { items: StoryHistoryRow[]; nextCursor: string | null };
export type StoryHistoryRead =
  | ({ status: 'ready' } & StoryHistoryPage)
  | { status: 'invalid' }
  | { status: 'denied' }
  | { status: 'unavailable' };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function validStoryHistoryCursor(value: unknown): value is string {
  // SignedCursor uses unpadded URL-safe base64; the token stays opaque.
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(value);
}
function kind(value: unknown): value is StoryKind {
  return value === 'TEXT' || value === 'PHOTO' || value === 'VIDEO';
}
function audience(value: unknown): value is StoryAudience {
  return (
    value === 'PUBLIC' || value === 'FOLLOWERS' || value === 'FRIENDS' || value === 'CLOSE_FRIENDS'
  );
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function checkedStoryHistory(
  raw: unknown,
  owner: string,
  requestedCursor?: string,
): StoryHistoryPage | null {
  const page = record(raw);
  if (
    !isUuid(owner) ||
    (requestedCursor !== undefined && !validStoryHistoryCursor(requestedCursor)) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > LIMIT ||
    page.totalCount !== null ||
    (page.nextCursor !== null &&
      (!validStoryHistoryCursor(page.nextCursor) || page.nextCursor === requestedCursor))
  )
    return null;

  const items: StoryHistoryRow[] = [];
  const seen = new Set<string>();
  let previousAt: string | null = null;
  let previousId: string | null = null;
  for (const entry of page.items as unknown[]) {
    const row = record(entry);
    if (
      !row ||
      !isUuid(row.id) ||
      row.authorId !== owner ||
      !kind(row.kind) ||
      !audience(row.audience) ||
      (row.textBody != null && (typeof row.textBody !== 'string' || row.textBody.length > 500)) ||
      (row.kind === 'TEXT' && (typeof row.textBody !== 'string' || row.textBody.length === 0)) ||
      !count(row.viewCount) ||
      !count(row.reactionCount) ||
      typeof row.createdAt !== 'string' ||
      typeof row.expiresAt !== 'string' ||
      (row.archivedAt != null && typeof row.archivedAt !== 'string')
    )
      return null;
    const created = instantKey(row.createdAt);
    const expiry = instantKey(row.expiresAt);
    const archived = row.archivedAt == null ? null : instantKey(row.archivedAt);
    const id = row.id.toLowerCase();
    if (
      !created ||
      !expiry ||
      expiry <= created ||
      (row.archivedAt != null && (!archived || archived < expiry)) ||
      seen.has(id) ||
      (previousAt !== null &&
        (created > previousAt ||
          (created === previousAt && previousId !== null && id >= previousId)))
    )
      return null;
    seen.add(id);
    previousAt = created;
    previousId = id;
    // Metadata only. Do not project media, signed links, sticker payloads, viewer identity or other
    // incidental fields onto this surface. A photo/video may have no remaining media after archiving.
    items.push({
      id: row.id,
      kind: row.kind,
      audience: row.audience,
      body: typeof row.textBody === 'string' ? row.textBody : null,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      archivedAt: typeof row.archivedAt === 'string' ? row.archivedAt : null,
      viewCount: row.viewCount,
      reactionCount: row.reactionCount,
    });
  }
  return { items, nextCursor: page.nextCursor };
}

/** Native expiry is strictly before now, not at equality. Keep full returned instant precision. */
export function storyLifeState(story: StoryHistoryRow, now: number): string {
  if (story.archivedAt !== null) return 'Archived';
  const expiry = instantKey(story.expiresAt);
  const current = instantKey(new Date(now).toISOString());
  return expiry && current ? (expiry < current ? 'Expired' : 'Live window') : 'Expiry unavailable';
}

export async function readOwnStoryHistory(cursor: unknown): Promise<StoryHistoryRead> {
  if (cursor !== undefined && !validStoryHistoryCursor(cursor)) return { status: 'invalid' };
  try {
    const owner = ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
    if (!owner) return { status: 'unavailable' };
    const query = new URLSearchParams({ limit: String(LIMIT) });
    if (cursor !== undefined) query.set('cursor', cursor);
    const raw = await api<unknown>('/api/v1/stories/archive?' + query.toString(), READ);
    if (ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) !== owner)
      return { status: 'unavailable' };
    const page = checkedStoryHistory(raw, owner, cursor);
    return page ? { status: 'ready', ...page } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 400 && error.code === 'INVALID_CURSOR' && cursor !== undefined)
        return { status: 'invalid' };
      return { status: 'unavailable' };
    }
    if (error instanceof TypeError) return { status: 'unavailable' };
    throw error;
  }
}
