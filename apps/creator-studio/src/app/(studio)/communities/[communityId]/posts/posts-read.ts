import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { readOwnScope } from '../../../pages/managed-pages-read';
import { isUuid } from '../../../content/post-receipt';
import { instantKey } from '../../../content/scheduled/scheduled-receipt';
import { readPollSummary, type PollRead } from '../../../content/poll-read';
import { readPostMediaSummary } from '@/lib/post-media-summary';
import { checkedCommunity } from '../community-read';
import { communityDisplayName } from '../presentation-receipt';

export const POST_LIMIT = 20;
const CURSOR = /^[A-Za-z0-9_-]{1,2048}$/;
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
export interface VisiblePost {
  id: string;
  body: string;
  createdAt: string;
  edited: boolean;
  reactionCount: number;
  commentCount: number;
  shareCount: number;
  mediaLabel: string;
  poll?: PollRead;
}
export interface VisiblePage {
  items: VisiblePost[];
  nextCursor: string | null;
}
/** Existing authorized PostView only: no signed media, profile IDs, location, shared-post/details hydration or private metadata. */
export function checkedCommunityPosts(
  raw: unknown,
  communityId: string,
  cursor?: string,
): VisiblePage | null {
  const page = object(raw);
  if (
    !isUuid(communityId) ||
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > POST_LIMIT ||
    page.totalCount !== null ||
    (page.empty !== undefined && page.empty !== (page.items.length === 0)) ||
    (page.nextCursor !== null &&
      (!validCursor(page.nextCursor) || page.nextCursor === cursor || page.items.length === 0))
  )
    return null;
  const items: VisiblePost[] = [],
    seen = new Set<string>();
  let previous: string | null = null;
  for (const value of page.items as unknown[]) {
    const row = object(value),
      created = instantKey(row?.createdAt),
      edited = instantKey(row?.editedAt);
    if (
      !row ||
      !isUuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !isUuid(row.communityId) ||
      row.communityId.toLowerCase() !== communityId.toLowerCase() ||
      row.state !== 'PUBLISHED' ||
      row.pendingApproval !== false ||
      row.archivedAt != null ||
      row.scheduledFor != null ||
      (row.body != null && typeof row.body !== 'string') ||
      !created ||
      typeof row.createdAt !== 'string' ||
      (row.editedAt != null && (!edited || edited < created)) ||
      !count(row.reactionCount) ||
      !count(row.commentCount) ||
      !count(row.shareCount)
    )
      return null;
    const order = created + row.id.toLowerCase();
    if (previous !== null && order >= previous) return null;
    previous = order;
    seen.add(row.id.toLowerCase());
    const poll = readPollSummary(row);
    items.push({
      id: row.id,
      body: typeof row.body === 'string' ? row.body : '',
      createdAt: row.createdAt,
      edited: edited !== null,
      reactionCount: row.reactionCount,
      commentCount: row.commentCount,
      shareCount: row.shareCount,
      mediaLabel: readPostMediaSummary(row.media),
      ...(poll ? { poll } : {}),
    });
  }
  return { items, nextCursor: page.nextCursor };
}
type ScopeFailure = { status: 'missing' | 'denied' | 'unavailable' };
type Header =
  | { status: 'ready'; value: NonNullable<ReturnType<typeof checkedCommunity>> }
  | ScopeFailure;
export type CommunityPostsRead =
  | { status: 'ready'; communityId: string; name: string; timeline: VisiblePage }
  | ScopeFailure
  | { status: 'cursor-error' };
const read = { expectedStatus: 200, cache: 'no-store' as const };
async function failure(error: unknown): Promise<ScopeFailure> {
  if (error instanceof ApiError) {
    if (error.isUnauthenticated) await redirectUnauthenticated();
    if (error.isForbidden) return { status: 'denied' };
    if (error.status === 404) return { status: 'missing' };
  }
  return { status: 'unavailable' };
}
async function header(path: string, id: string, actor: string): Promise<Header> {
  try {
    const raw = object(await api<unknown>(path, read));
    const current = checkedCommunity(raw, id, actor);
    if (!current) return { status: 'unavailable' };
    if (
      raw?.canRead !== true ||
      (current.viewerRole !== 'OWNER' && current.viewerRole !== 'MODERATOR')
    )
      return { status: 'denied' };
    return { status: 'ready', value: current };
  } catch (error) {
    return failure(error);
  }
}
export async function readCommunityPosts(
  communityId: unknown,
  cursor: unknown,
): Promise<CommunityPostsRead> {
  if (!isUuid(communityId)) return { status: 'missing' };
  if (cursor !== undefined && !validCursor(cursor)) return { status: 'cursor-error' };
  const own = await readOwnScope();
  if (own.status !== 'ready') return { status: own.status };
  const actor = own.value.actor,
    path = '/api/v1/communities/' + encodeURIComponent(communityId);
  const initial = await header(path, communityId, actor);
  if (initial.status !== 'ready') return initial;
  const query = new URLSearchParams({ limit: String(POST_LIMIT) });
  if (typeof cursor === 'string') query.set('cursor', cursor);
  let timeline: VisiblePage | null;
  try {
    timeline = checkedCommunityPosts(
      await api<unknown>(
        '/api/v1/posts/community/' + encodeURIComponent(communityId) + '/page?' + query.toString(),
        read,
      ),
      communityId,
      typeof cursor === 'string' ? cursor : undefined,
    );
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 400 &&
      error.code === 'INVALID_CURSOR' &&
      typeof cursor === 'string'
    )
      return { status: 'cursor-error' };
    return failure(error);
  }
  if (!timeline) return { status: 'unavailable' };
  const ownAfter = await readOwnScope();
  if (ownAfter.status !== 'ready') return { status: ownAfter.status };
  if (ownAfter.value.actor !== actor) return { status: 'unavailable' };
  const final = await header(path, communityId, actor);
  if (final.status !== 'ready') return final;
  if (
    final.value.viewerRole !== initial.value.viewerRole ||
    final.value.slug !== initial.value.slug ||
    final.value.visibility !== initial.value.visibility
  )
    return { status: 'unavailable' };
  return {
    status: 'ready',
    communityId: final.value.id,
    name: communityDisplayName(final.value.name, final.value.slug),
    timeline,
  };
}
