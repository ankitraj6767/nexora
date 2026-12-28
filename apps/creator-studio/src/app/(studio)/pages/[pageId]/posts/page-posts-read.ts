import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../../content/post-receipt';
import { instantKey } from '../../../content/scheduled/scheduled-receipt';
import { readPostMediaSummary } from '@/lib/post-media-summary';
import { readPollSummary, type PollRead } from '../../../content/poll-read';
import { readPostPrivacyLabel } from '../../../content/post-privacy-read';
import { readPlaceLabel } from '../../../content/place-read';
import { checkedPageDetails } from '../page-read';

const LIMIT = 20;
const CURSOR = /^[A-Za-z0-9_-]{1,2048}$/;
const read = { expectedStatus: 200, cache: 'no-store' } as const;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
export interface PagePost {
  id: string;
  body: string;
  createdAt: string;
  reactionCount: number;
  commentCount: number;
  shareCount: number;
  edited: boolean;
  poll?: PollRead;
  privacyLabel: string;
  mediaLabel: string;
  placeLabel?: string;
}
export interface PagePostList {
  items: PagePost[];
  nextCursor: string | null;
}
export function checkedPagePosts(
  raw: unknown,
  pageId: string,
  cursor?: string,
): PagePostList | null {
  const envelope = object(raw);
  if (
    !envelope ||
    !Array.isArray(envelope.items) ||
    envelope.items.length > LIMIT ||
    (envelope.nextCursor !== null &&
      (typeof envelope.nextCursor !== 'string' ||
        !CURSOR.test(envelope.nextCursor) ||
        envelope.nextCursor === cursor)) ||
    (envelope.totalCount !== null &&
      (!count(envelope.totalCount) || envelope.totalCount < envelope.items.length))
  )
    return null;
  const seen = new Set<string>(),
    items: PagePost[] = [];
  let previous: string | null = null;
  for (const value of envelope.items as unknown[]) {
    const p = object(value),
      byline = object(p?.authorPage),
      created = instantKey(p?.createdAt),
      edited = instantKey(p?.editedAt);
    if (
      !p ||
      !byline ||
      !isUuid(p.id) ||
      seen.has(p.id.toLowerCase()) ||
      !isUuid(byline.pageId) ||
      byline.pageId.toLowerCase() !== pageId.toLowerCase() ||
      p.authorId != null ||
      p.authorHandle != null ||
      p.authorDisplayName != null ||
      p.communityId != null ||
      p.eventId != null ||
      p.state !== 'PUBLISHED' ||
      p.audience !== 'PUBLIC' ||
      p.pendingApproval !== false ||
      p.scheduledFor != null ||
      p.archivedAt != null ||
      (p.pageUnavailable != null && p.pageUnavailable !== false) ||
      (p.body != null && typeof p.body !== 'string') ||
      !count(p.reactionCount) ||
      !count(p.commentCount) ||
      !count(p.shareCount) ||
      !created ||
      typeof p.createdAt !== 'string' ||
      (p.editedAt != null && (!edited || edited < created))
    )
      return null;
    const order = created + p.id.toLowerCase();
    if (previous !== null && order >= previous) return null;
    previous = order;
    seen.add(p.id.toLowerCase());
    const poll = readPollSummary(p);
    const placeLabel = readPlaceLabel(p.location);
    items.push({
      id: p.id,
      body: typeof p.body === 'string' ? p.body : '',
      ...(poll ? { poll } : {}),
      ...(placeLabel ? { placeLabel } : {}),
      privacyLabel: readPostPrivacyLabel(p),
      mediaLabel: readPostMediaSummary(p.media),
      createdAt: p.createdAt,
      reactionCount: p.reactionCount,
      commentCount: p.commentCount,
      shareCount: p.shareCount,
      edited: edited !== null,
    });
  }
  return { items, nextCursor: envelope.nextCursor };
}
export type PagePostsRead =
  | { status: 'ready'; name: string; timeline: PagePostList }
  | { status: 'unpublished' | 'missing' | 'denied' | 'unavailable' | 'cursor-error' };
export async function readPagePosts(pageId: unknown, cursor: unknown): Promise<PagePostsRead> {
  if (!isUuid(pageId)) return { status: 'missing' };
  if (cursor !== undefined && (typeof cursor !== 'string' || !CURSOR.test(cursor)))
    return { status: 'cursor-error' };
  try {
    const actor = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!actor) return { status: 'unavailable' };
    const page = checkedPageDetails(
      await api<unknown>('/api/v1/pages/' + encodeURIComponent(pageId), read),
      pageId,
      actor,
    );
    if (!page) return { status: 'unavailable' };
    if (!page.viewerRole) return { status: 'denied' };
    if (page.state !== 'PUBLISHED') return { status: 'unpublished' };
    const params = new URLSearchParams({ limit: String(LIMIT) });
    if (typeof cursor === 'string') params.set('cursor', cursor);
    const timeline = checkedPagePosts(
      await api<unknown>(
        '/api/v1/posts/page/' + encodeURIComponent(pageId) + '/page?' + params.toString(),
        read,
      ),
      pageId,
      typeof cursor === 'string' ? cursor : undefined,
    );
    return timeline ? { status: 'ready', name: page.name, timeline } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 404) return { status: 'missing' };
      if (error.status === 400 && typeof cursor === 'string') return { status: 'cursor-error' };
    }
    return { status: 'unavailable' };
  }
}
