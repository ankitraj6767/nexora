import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { readPostMediaSummary } from '@/lib/post-media-summary';
import { isUuid, ownAuthorId } from '../post-receipt';
import { instantKey } from '../scheduled/scheduled-receipt';
import { readPollSummary, type PollRead } from '../poll-read';
import { readPostPrivacyLabel } from '../post-privacy-read';
import { readPlaceLabel } from '../place-read';
import type { Audience } from '@/lib/types';
import { checkedAudiencePost } from '../[postId]/audience/receipt';

export const PUBLISHED_LIMIT = 20;
const CURSOR = /^[A-Za-z0-9_-]{1,2048}$/;
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
const AUDIENCES: readonly Audience[] = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
  'CUSTOM',
];
export function validCursor(raw: unknown): raw is string {
  return typeof raw === 'string' && CURSOR.exec(raw)?.[0] === raw;
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 2147483647;
}
function audience(raw: unknown): raw is Audience {
  return AUDIENCES.some((value) => raw === value);
}
function nativePageName(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length <= 120 &&
    [...raw].some((c) => (c.codePointAt(0) ?? 0) > 32)
  );
}
export interface PublishedRow {
  id: string;
  authorPage?: { pageId: string; slug: string; name: string };
  pageUnavailable: boolean;
  createdAt: string;
  edited: boolean;
  audience: Audience;
  body: string;
  poll?: PollRead;
  placeLabel?: string;
  privacyLabel: string;
  mediaLabel: string;
  reactionCount: number;
  commentCount: number;
  shareCount: number;
  canChangeAudience: boolean;
}
export interface PublishedPage {
  items: PublishedRow[];
  nextCursor: string | null;
}
/** Exact visible native own PostView rows, no author attribution inferred from a withheld Page operator. */
export function checkedPublishedPage(
  raw: unknown,
  owner: string,
  cursor?: string,
): PublishedPage | null {
  const page = object(raw);
  if (
    !isUuid(owner) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > PUBLISHED_LIMIT ||
    page.totalCount !== null ||
    (page.empty !== undefined && page.empty !== (page.items.length === 0)) ||
    (page.nextCursor !== null &&
      (!validCursor(page.nextCursor) || page.nextCursor === cursor || page.items.length === 0))
  )
    return null;
  const items: PublishedRow[] = [],
    seen = new Set<string>();
  let previous: string | null = null;
  for (const value of page.items as unknown[]) {
    const p = object(value),
      created = instantKey(p?.createdAt),
      edited = instantKey(p?.editedAt);
    if (
      !p ||
      !isUuid(p.id) ||
      seen.has(p.id.toLowerCase()) ||
      p.isOwn !== true ||
      p.state !== 'PUBLISHED' ||
      p.pendingApproval !== false ||
      p.archivedAt != null ||
      p.scheduledFor != null ||
      !audience(p.audience) ||
      (p.body != null && typeof p.body !== 'string') ||
      !created ||
      typeof p.createdAt !== 'string' ||
      (p.editedAt != null && (!edited || edited < created)) ||
      !count(p.reactionCount) ||
      !count(p.commentCount) ||
      !count(p.shareCount)
    )
      return null;
    let authorPage: PublishedRow['authorPage'];
    if (p.authorPage != null) {
      const byline = object(p.authorPage);
      if (
        !byline ||
        !isUuid(byline.pageId) ||
        !nativePageName(byline.name) ||
        typeof byline.slug !== 'string' ||
        SLUG.exec(byline.slug)?.[0] !== byline.slug ||
        p.authorId != null ||
        p.authorHandle != null ||
        p.authorDisplayName != null
      )
        return null;
      authorPage = { pageId: byline.pageId, slug: byline.slug, name: byline.name };
    } else if (p.authorId != null) {
      if (p.authorId !== owner) return null;
    } else if (p.authorHandle != null || p.authorDisplayName != null) return null;
    const order = created + p.id.toLowerCase();
    if (previous !== null && order >= previous) return null;
    previous = order;
    seen.add(p.id.toLowerCase());
    const poll = readPollSummary(p),
      placeLabel = readPlaceLabel(p.location);
    items.push({
      id: p.id,
      ...(authorPage ? { authorPage } : {}),
      pageUnavailable: p.authorId == null && !authorPage,
      createdAt: p.createdAt,
      edited: edited !== null,
      audience: p.audience,
      body: typeof p.body === 'string' ? p.body : '',
      ...(poll ? { poll } : {}),
      ...(placeLabel ? { placeLabel } : {}),
      privacyLabel: readPostPrivacyLabel(p),
      mediaLabel: readPostMediaSummary(p.media),
      reactionCount: p.reactionCount,
      commentCount: p.commentCount,
      shareCount: p.shareCount,
      canChangeAudience: checkedAudiencePost(p, p.id, owner) !== null,
    });
  }
  return { items, nextCursor: page.nextCursor };
}
export type PublishedRead =
  | { status: 'ready'; owner: string; timeline: PublishedPage }
  | { status: 'invalid' | 'denied' | 'unavailable' };
const READ = { expectedStatus: 200, cache: 'no-store' as const };
export async function readOwnPublished(cursor: unknown): Promise<PublishedRead> {
  if (cursor !== undefined && !validCursor(cursor)) return { status: 'invalid' };
  try {
    const owner = ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
    if (!owner) return { status: 'unavailable' };
    const query = new URLSearchParams({ limit: String(PUBLISHED_LIMIT) });
    if (typeof cursor === 'string') query.set('cursor', cursor);
    const timeline = checkedPublishedPage(
      await api<unknown>('/api/v1/posts/mine/page?' + query.toString(), READ),
      owner,
      typeof cursor === 'string' ? cursor : undefined,
    );
    if (!timeline) return { status: 'unavailable' };
    if (ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) !== owner)
      return { status: 'unavailable' };
    return { status: 'ready', owner, timeline };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 400 && error.code === 'INVALID_CURSOR' && typeof cursor === 'string')
        return { status: 'invalid' };
    }
    return { status: 'unavailable' };
  }
}
