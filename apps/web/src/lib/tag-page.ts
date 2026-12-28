import { api, ApiError } from './api';
import { normaliseTag, tagPath } from './hashtags';
import { canonicalInboxBefore, canonicalInboxCursor } from './inbox-navigation';
import type { PostView } from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT = 20;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const tagViewer = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
export function routeTag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const direct = normaliseTag(value);
  if (direct) return direct;
  // Next may already have decoded the route segment. Decode at most once, never throw on malformed escapes.
  try {
    return normaliseTag(decodeURIComponent(value));
  } catch {
    return null;
  }
}
export type CurrentTagSummary = { tag: string; following: boolean; postCount: number };
export function exactTagSummary(value: unknown, tag: string): CurrentTagSummary | null {
  return record(value) &&
    value.tag === tag &&
    typeof value.following === 'boolean' &&
    count(value.postCount)
    ? { tag, following: value.following, postCount: value.postCount }
    : null;
}
export function exactTagFollow(value: unknown, tag: string, desired: boolean): boolean {
  return record(value) && value.tag === tag && value.following === desired;
}
function exactTagSpan(value: unknown): boolean {
  return (
    record(value) &&
    ['MENTION', 'HASHTAG', 'LINK', 'CASHTAG'].some((kind) => kind === value.kind) &&
    count(value.start) &&
    count(value.end) &&
    value.start < value.end &&
    typeof value.resolved === 'boolean' &&
    (value.hashtag == null || typeof value.hashtag === 'string') &&
    (value.targetUserId == null || tagViewer(value.targetUserId)) &&
    (value.url == null || typeof value.url === 'string')
  );
}
export type TagTimeline = { items: PostView[]; nextCursor: string | null };
export function exactTagTimeline(
  value: unknown,
  tag: string,
  cursor?: string,
  viewerId?: string,
): TagTimeline | null {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > LIMIT ||
    value.totalCount !== null
  )
    return null;
  const next = value.nextCursor === null ? null : canonicalInboxCursor(value.nextCursor);
  if (next === undefined || next === cursor) return null;
  const ids = new Set<string>(),
    items: PostView[] = [];
  for (const row of value.items as unknown[]) {
    if (
      !record(row) ||
      !tagViewer(row.id) ||
      ids.has(row.id.toLowerCase()) ||
      !canonicalInboxBefore(row.createdAt) ||
      typeof row.kind !== 'string' ||
      !row.kind ||
      !['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE', 'CUSTOM'].some(
        (a) => a === row.audience,
      ) ||
      row.state !== 'PUBLISHED' ||
      row.pendingApproval !== false ||
      row.archivedAt != null ||
      typeof row.replySettings !== 'string' ||
      typeof row.allowReshare !== 'boolean' ||
      !Array.isArray(row.entities) ||
      !row.entities.every(exactTagSpan) ||
      !row.entities.some(
        (entity) => record(entity) && entity.kind === 'HASHTAG' && entity.hashtag === tag,
      ) ||
      !count(row.reactionCount) ||
      !count(row.commentCount) ||
      !count(row.shareCount) ||
      typeof row.canReply !== 'boolean' ||
      typeof row.isOwn !== 'boolean' ||
      (row.body != null && typeof row.body !== 'string') ||
      (row.authorId != null &&
        (!tagViewer(row.authorId) ||
          (viewerId !== undefined && row.isOwn !== (row.authorId === viewerId)))) ||
      (row.authorPage != null &&
        (!record(row.authorPage) || !tagViewer(row.authorPage.pageId) || row.authorId != null))
    )
      return null;
    ids.add(row.id.toLowerCase());
    items.push(row as unknown as PostView);
  }
  return { items, nextCursor: next };
}
export function exactTagTrend(value: unknown, tag: string): number | null {
  if (
    !record(value) ||
    !Array.isArray(value.terms) ||
    value.terms.length > 20 ||
    !canonicalInboxBefore(value.computedAt)
  )
    return null;
  const matching = (value.terms as unknown[]).filter((row) => record(row) && row.term === tag);
  if (matching.length !== 1) return null;
  const row = matching[0];
  return record(row) && count(row.volume) && row.volume > 0 && canonicalInboxBefore(row.computedAt)
    ? row.volume
    : null;
}
export function exactRelatedTags(value: unknown, tag: string): string[] {
  if (
    !record(value) ||
    !Array.isArray(value.results) ||
    value.results.length > 8 ||
    typeof value.hasMore !== 'boolean' ||
    typeof value.degraded !== 'boolean'
  )
    return [];
  const result = new Set<string>();
  for (const row of value.results as unknown[]) {
    if (
      !record(row) ||
      row.type !== 'HASHTAG' ||
      typeof row.id !== 'string' ||
      !row.id ||
      typeof row.title !== 'string' ||
      normaliseTag(row.title) !== row.title
    )
      continue;
    if (row.title !== tag) result.add(row.title);
  }
  return [...result];
}
export type TagRead =
  | {
      kind: 'ready';
      viewerId: string;
      tag: string;
      cursor?: string;
      summary: CurrentTagSummary;
      timeline: TagTimeline;
      trending: number | null;
      related: string[];
    }
  | { kind: 'unavailable' | 'denied' | 'invalid-cursor'; reviewHref: string };

export const tagReadScope = { expectedStatus: 200, rejectRedirect: true, noRetry: true } as const;
export async function currentTagViewer(viewerId: unknown): Promise<boolean> {
  if (!tagViewer(viewerId)) return false;
  try {
    const me = await api<unknown>('/api/v1/users/me', tagReadScope);
    return record(me) && me.userId === viewerId;
  } catch {
    return false;
  }
}
export async function readTagPage(
  viewerId: unknown,
  tag: string,
  requestedCursor: unknown,
): Promise<TagRead> {
  const reviewHref = tagPath(tag);
  const unavailable = { kind: 'unavailable', reviewHref } as const;
  if (!tagViewer(viewerId) || normaliseTag(tag) !== tag) return unavailable;
  const cursor = canonicalInboxCursor(requestedCursor);
  if (requestedCursor !== undefined && !cursor) return { kind: 'invalid-cursor', reviewHref };
  if (!(await currentTagViewer(viewerId))) return unavailable;
  const encoded = encodeURIComponent(tag);
  try {
    const summary = exactTagSummary(
      await api<unknown>(`/api/v1/hashtags/${encoded}`, tagReadScope),
      tag,
    );
    if (!summary) return unavailable;
    const query = new URLSearchParams({ limit: String(LIMIT), ...(cursor ? { cursor } : {}) });
    const timeline = exactTagTimeline(
      await api<unknown>(`/api/v1/hashtags/${encoded}/posts?${query}`, tagReadScope),
      tag,
      cursor,
      viewerId,
    );
    if (!timeline) return unavailable;
    // The signed page is the content; context is optional and never widens its authorized rows.
    const [trending, related] = await Promise.all([
      cursor
        ? Promise.resolve(null)
        : api<unknown>('/api/v1/search/trending?limit=20', tagReadScope).catch(() => null),
      !cursor && Array.from(tag).length >= 2
        ? api<unknown>(`/api/v1/search/hashtags?q=${encoded}&limit=8`, tagReadScope).catch(
            () => null,
          )
        : Promise.resolve(null),
    ]);
    return {
      kind: 'ready',
      viewerId,
      tag,
      cursor,
      summary,
      timeline,
      trending: exactTagTrend(trending, tag),
      related: exactRelatedTags(related, tag),
    };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404) return { kind: 'denied', reviewHref };
      if (error.status === 400 && error.code === 'INVALID_CURSOR')
        return { kind: 'invalid-cursor', reviewHref };
    }
    return unavailable;
  }
}
