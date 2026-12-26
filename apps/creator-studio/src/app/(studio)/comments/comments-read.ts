import { checkedCommentGif } from '@/lib/comment-gif-preview';
import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { CommentControls, CreatorHeldComment, ListedAccount } from '@/lib/types';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import { instantKey } from '../content/scheduled/scheduled-receipt';
import { validScheduledCursor } from '../content/scheduled/scheduled-list';
import { exactControls } from './comment-settings-receipt';
export const RESTRICTED_SHOWN = 50;
const HELD_LIMIT = 20;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function optionalString(raw: unknown): raw is string | null | undefined {
  return raw == null || typeof raw === 'string';
}
function instant(raw: unknown): raw is string {
  return typeof raw === 'string' && instantKey(raw) !== null;
}
interface HeldPage {
  items: CreatorHeldComment[];
  nextCursor: string | null;
}
export function checkedHeldComments(raw: unknown): HeldPage | null {
  const page = object(raw);
  if (
    !Array.isArray(page?.items) ||
    page.items.length > HELD_LIMIT ||
    (page.nextCursor != null && !validScheduledCursor(page.nextCursor)) ||
    (page.totalCount != null &&
      (typeof page.totalCount !== 'number' ||
        !Number.isSafeInteger(page.totalCount) ||
        page.totalCount < page.items.length))
  )
    return null;
  const items: CreatorHeldComment[] = [];
  const seen = new Set<string>();
  let previousTime: string | null = null,
    previousId: string | null = null;
  for (const value of page.items as unknown[]) {
    const c = object(value);
    if (
      !c ||
      !isUuid(c.commentId) ||
      seen.has(c.commentId.toLowerCase()) ||
      !isUuid(c.postId) ||
      !isUuid(c.authorId) ||
      typeof c.depth !== 'number' ||
      !Number.isInteger(c.depth) ||
      c.depth < 0 ||
      c.depth > 3 ||
      (c.depth === 0
        ? c.parentCommentId != null
        : !isUuid(c.parentCommentId) ||
          c.parentCommentId.toLowerCase() === c.commentId.toLowerCase()) ||
      typeof c.body !== 'string' ||
      (c.heldReason !== 'CONTROLS' &&
        c.heldReason !== 'RESTRICTED' &&
        c.heldReason !== 'LIMITED') ||
      !instant(c.createdAt) ||
      !optionalString(c.authorHandle) ||
      !optionalString(c.authorDisplayName) ||
      !optionalString(c.postExcerpt) ||
      !optionalString(c.postPageName)
    )
      return null;
    const time = instantKey(c.createdAt),
      id = c.commentId.toLowerCase(),
      edited = instantKey(c.editedAt);
    if (
      time === null ||
      (c.editedAt != null && (edited === null || edited < time)) ||
      (previousTime !== null &&
        (time < previousTime || (time === previousTime && previousId !== null && id <= previousId)))
    )
      return null;
    seen.add(id);
    previousTime = time;
    previousId = id;
    const gifPreview = checkedCommentGif(c.gif, c.gifUnavailable);
    items.push({
      ...(gifPreview ? { gifPreview } : {}),
      commentId: c.commentId,
      postId: c.postId,
      authorId: c.authorId,
      depth: c.depth,
      body: c.body,
      heldReason: c.heldReason,
      createdAt: c.createdAt,
      ...(isUuid(c.parentCommentId) ? { parentCommentId: c.parentCommentId } : {}),
      ...(typeof c.editedAt === 'string' ? { editedAt: c.editedAt } : {}),
      ...(typeof c.authorHandle === 'string' ? { authorHandle: c.authorHandle } : {}),
      ...(typeof c.authorDisplayName === 'string'
        ? { authorDisplayName: c.authorDisplayName }
        : {}),
      ...(typeof c.postExcerpt === 'string' ? { postExcerpt: c.postExcerpt } : {}),
      ...(typeof c.postPageName === 'string' ? { postPageName: c.postPageName } : {}),
    });
  }
  // A parent may not be in this page; where it is present, the post/depth must agree.
  const byId = new Map(items.map((item) => [item.commentId.toLowerCase(), item]));
  for (const item of items) {
    const parent = item.parentCommentId ? byId.get(item.parentCommentId.toLowerCase()) : undefined;
    if (
      parent &&
      (parent.postId.toLowerCase() !== item.postId.toLowerCase() || parent.depth !== item.depth - 1)
    )
      return null;
  }
  return { items, nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : null };
}
export type RestrictionBoundary = { since: string; userId: string };
export type RestrictionRow = ListedAccount & { since: string };
export function restrictionBoundary(since: unknown, id: unknown): RestrictionBoundary | null {
  return instant(since) && isUuid(id) ? { since, userId: id } : null;
}
export function checkedRestrictions(
  raw: unknown,
  actor: string,
  boundary: RestrictionBoundary | null,
): RestrictionRow[] | null {
  if (!Array.isArray(raw) || raw.length > RESTRICTED_SHOWN || !isUuid(actor)) return null;
  const rows: RestrictionRow[] = [];
  const seen = new Set<string>();
  let previousTime = boundary ? instantKey(boundary.since) : null,
    previousId = boundary?.userId.toLowerCase() ?? null;
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.userId) ||
      row.userId.toLowerCase() === actor.toLowerCase() ||
      seen.has(row.userId.toLowerCase()) ||
      !instant(row.since) ||
      !optionalString(row.handle) ||
      !optionalString(row.displayName)
    )
      return null;
    const time = instantKey(row.since),
      id = row.userId.toLowerCase();
    if (
      time === null ||
      (previousTime !== null &&
        (time > previousTime || (time === previousTime && previousId !== null && id >= previousId)))
    )
      return null;
    previousTime = time;
    previousId = id;
    seen.add(id);
    rows.push({
      userId: row.userId,
      since: row.since,
      ...(typeof row.handle === 'string' ? { handle: row.handle } : {}),
      ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}),
    });
  }
  return rows;
}
type Read<T> = { status: 'ready'; value: T } | { status: 'denied' | 'unavailable' };
type Reads = {
  held: Read<HeldPage>;
  controls: Read<CommentControls>;
  restricted: Read<RestrictionRow[]>;
};
const read = { expectedStatus: 200, cache: 'no-store' as const };
async function section<T>(path: string, check: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const value = check(await api<unknown>(path, read));
    return value !== null ? { status: 'ready', value } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
function all(status: 'denied' | 'unavailable'): Reads {
  return { held: { status }, controls: { status }, restricted: { status } };
}
export async function readComments(
  cursor: unknown,
  before: unknown,
  beforeId: unknown,
): Promise<Reads> {
  let actor: string;
  try {
    const current = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!current) return all('unavailable');
    actor = current;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return all('denied');
    }
    return all('unavailable');
  }
  const heldQuery = new URLSearchParams({ limit: String(HELD_LIMIT) });
  if (validScheduledCursor(cursor)) heldQuery.set('cursor', cursor);
  const restrictedQuery = new URLSearchParams({ limit: String(RESTRICTED_SHOWN) });
  const boundary = restrictionBoundary(before, beforeId);
  if (boundary) {
    restrictedQuery.set('before', boundary.since);
    restrictedQuery.set('beforeId', boundary.userId);
  }
  const [held, controls, restricted] = await Promise.all([
    cursor != null && !validScheduledCursor(cursor)
      ? Promise.resolve({ status: 'unavailable' } as const)
      : section('/api/v1/creators/me/comments/held?' + heldQuery.toString(), (raw) => {
          const page = checkedHeldComments(raw);
          return page && (page.nextCursor === null || page.nextCursor !== cursor) ? page : null;
        }),
    section('/api/v1/comments/controls', exactControls),
    (before != null || beforeId != null) && !boundary
      ? Promise.resolve({ status: 'unavailable' } as const)
      : section('/api/v1/graph/restrictions?' + restrictedQuery.toString(), (raw) =>
          checkedRestrictions(raw, actor, boundary),
        ),
  ]);
  return { held, controls, restricted };
}
export function commentsHref(cursor: unknown, boundary: RestrictionBoundary | null): string {
  const query = new URLSearchParams();
  if (validScheduledCursor(cursor)) query.set('cursor', cursor);
  if (boundary) {
    query.set('before', boundary.since);
    query.set('beforeId', boundary.userId);
  }
  return query.size ? '/comments?' + query.toString() : '/comments';
}
