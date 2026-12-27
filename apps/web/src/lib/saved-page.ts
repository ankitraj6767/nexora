import { api, ApiError } from './api';
import { canonicalInboxBefore, canonicalInboxCursor } from './inbox-navigation';
import type { PostView, ProfileView } from './types';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function savedOwner(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function javaBlank(value: string): boolean {
  return Array.from(value).every((char) => {
    const c = char.charCodeAt(0);
    return (
      (c >= 9 && c <= 13) ||
      (c >= 28 && c <= 32) ||
      c === 0x1680 ||
      (c >= 0x2000 && c <= 0x2006) ||
      (c >= 0x2008 && c <= 0x200a) ||
      c === 0x2028 ||
      c === 0x2029 ||
      c === 0x205f ||
      c === 0x3000
    );
  });
}
/** Native collection labels preserve case and Java trim, and the URL's explicit empty value is
 * the unlabelled collection. Do not reinterpret arbitrary whitespace or a repeated query. */
export function savedCollectionName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 60 &&
    value.charCodeAt(0) > 32 &&
    value.charCodeAt(value.length - 1) > 32 &&
    !javaBlank(value)
  );
}
export type SavedCollection = { name: string | null; count: number; isDefault: boolean };
export function exactSavedCollections(value: unknown): SavedCollection[] | null {
  if (!Array.isArray(value) || value.length > 51) return null;
  const rows: SavedCollection[] = [],
    names = new Set<string | null>();
  let named = 0;
  for (const row of value as unknown[]) {
    if (!record(row) || !count(row.count) || row.count < 1 || typeof row.isDefault !== 'boolean')
      return null;
    const name = row.name ?? null;
    if (row.isDefault ? name !== null : !savedCollectionName(name)) return null;
    if (name !== null && !savedCollectionName(name)) return null;
    if (names.has(name) || (!row.isDefault && ++named > 50)) return null;
    names.add(name);
    rows.push({ name, count: row.count, isDefault: row.isDefault });
  }
  return rows;
}
export type SavedPageReceipt = { items: PostView[]; nextCursor: string | null };
export function exactSavedPage(value: unknown, cursor?: string): SavedPageReceipt | null {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > 20 ||
    value.totalCount !== null
  )
    return null;
  const nextCursor = value.nextCursor === null ? null : canonicalInboxCursor(value.nextCursor);
  if (nextCursor === undefined || (nextCursor !== null && nextCursor === cursor)) return null;
  const items: PostView[] = [],
    ids = new Set<string>();
  for (const row of value.items as unknown[]) {
    if (
      !record(row) ||
      !savedOwner(row.id) ||
      ids.has(row.id.toLowerCase()) ||
      typeof row.viewerBookmarked !== 'boolean'
    )
      return null;
    ids.add(row.id.toLowerCase());
    // The current native hydration may observe an intervening own unsave. False is not a saved card.
    if (row.viewerBookmarked === false) continue;
    if (
      !canonicalInboxBefore(row.createdAt) ||
      typeof row.kind !== 'string' ||
      !row.kind ||
      typeof row.audience !== 'string' ||
      !['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'].includes(
        row.audience,
      ) ||
      typeof row.replySettings !== 'string' ||
      typeof row.allowReshare !== 'boolean' ||
      !Array.isArray(row.entities) ||
      !count(row.reactionCount) ||
      !count(row.commentCount) ||
      !count(row.shareCount) ||
      typeof row.canReply !== 'boolean' ||
      typeof row.isOwn !== 'boolean' ||
      typeof row.pendingApproval !== 'boolean' ||
      (row.body != null && typeof row.body !== 'string') ||
      (row.authorId != null && !savedOwner(row.authorId)) ||
      (row.authorPage != null &&
        (!record(row.authorPage) || !savedOwner(row.authorPage.pageId) || row.authorId != null))
    )
      return null;
    items.push(row as unknown as PostView);
  }
  return { items, nextCursor };
}
export type SavedRecovery = { kind: 'first' | 'retry' | 'review-all'; href: string };
export type SavedRead =
  | {
      kind: 'ready';
      viewerId: string;
      collection: string | undefined;
      page: SavedPageReceipt;
      collections: SavedCollection[];
    }
  | { kind: 'unavailable' | 'denied' | 'invalid-cursor'; recovery: SavedRecovery | null };
const scope = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
function href(collection?: string, cursor?: string) {
  const query = new URLSearchParams();
  if (collection !== undefined) query.set('collection', collection);
  if (cursor) query.set('cursor', cursor);
  return query.size ? '/saved?' + query.toString() : '/saved';
}
const first = (collection?: string): SavedRecovery => ({ kind: 'first', href: href(collection) });
const reviewAll = (collection?: string): SavedRecovery =>
  collection === undefined ? first() : { kind: 'review-all', href: '/saved' };
export async function readSavedPage(
  viewerId: unknown,
  requestedCollection: unknown,
  requestedCursor: unknown,
): Promise<SavedRead> {
  if (!savedOwner(viewerId)) return { kind: 'denied', recovery: null };
  if (
    Array.isArray(requestedCollection) ||
    Array.isArray(requestedCursor) ||
    (requestedCollection !== undefined &&
      requestedCollection !== '' &&
      !savedCollectionName(requestedCollection))
  )
    return { kind: 'unavailable', recovery: null };
  const collection = typeof requestedCollection === 'string' ? requestedCollection : undefined;
  try {
    const viewer = await api<ProfileView>('/api/v1/users/me', scope);
    if (viewer?.userId !== viewerId) return { kind: 'denied', recovery: null };
  } catch {
    return { kind: 'denied', recovery: null };
  }
  let collections: SavedCollection[] | null;
  try {
    collections = exactSavedCollections(await api<unknown>('/api/v1/bookmarks/collections', scope));
  } catch {
    return { kind: 'unavailable', recovery: collection === '' ? null : reviewAll(collection) };
  }
  if (!collections)
    return { kind: 'unavailable', recovery: collection === '' ? null : reviewAll(collection) };
  // A named label in a stale URL is not proof of an extant own collection. Never reflect it as one.
  if (
    collection !== undefined &&
    collection !== '' &&
    !collections.some((row) => row.name === collection)
  )
    return { kind: 'unavailable', recovery: reviewAll(collection) };
  const cursor = canonicalInboxCursor(requestedCursor);
  if (requestedCursor !== undefined && !cursor)
    return { kind: 'invalid-cursor', recovery: first(collection) };
  const query = new URLSearchParams({ limit: '20' });
  if (collection !== undefined) query.set('collection', collection);
  if (cursor) query.set('cursor', cursor);
  try {
    const page = exactSavedPage(await api<unknown>(`/api/v1/bookmarks?${query}`, scope), cursor);
    return page
      ? { kind: 'ready', viewerId, collection, page, collections }
      : { kind: 'unavailable', recovery: first(collection) };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 400 && error.code === 'INVALID_CURSOR')
        return { kind: 'invalid-cursor', recovery: first(collection) };
      if ([503, 504].includes(error.status))
        return { kind: 'unavailable', recovery: { kind: 'retry', href: href(collection, cursor) } };
      if ([401, 403].includes(error.status))
        return { kind: 'denied', recovery: collection === '' ? null : reviewAll(collection) };
    }
    return { kind: 'unavailable', recovery: collection === '' ? null : reviewAll(collection) };
  }
}
