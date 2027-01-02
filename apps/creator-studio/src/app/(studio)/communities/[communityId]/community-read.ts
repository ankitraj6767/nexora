import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import {
  checkedPresentation,
  isNativeCommunityName,
  type CommunityPresentation,
} from './presentation-receipt';
import { checkedPostMedia, type PostMediaRead } from '@/lib/post-media-preview';
import { isUuid, ownAuthorId } from '../../content/post-receipt';
import { instantKey } from '../../content/scheduled/scheduled-receipt';
import { validScheduledCursor } from '../../content/scheduled/scheduled-list';
export const QUEUE_LIMIT = 50;
type Role = 'OWNER' | 'MODERATOR' | 'MEMBER';
function role(raw: unknown): raw is Role {
  return raw === 'OWNER' || raw === 'MODERATOR' || raw === 'MEMBER';
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function count(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}
function optionalString(raw: unknown): raw is string | null | undefined {
  return raw == null || typeof raw === 'string';
}
interface CommunityDetails {
  id: string;
  name: string;
  slug: string;
  visibility: 'PUBLIC' | 'PRIVATE' | 'RESTRICTED';
  viewerRole: Role | null;
  memberCount: number;
  postCount: number;
  approvalRequired: boolean;
  postApprovalRequired: boolean;
  presentation?: CommunityPresentation;
}
export function checkedCommunity(
  raw: unknown,
  communityId: string,
  actor: string,
): CommunityDetails | null {
  const c = object(raw);
  if (
    !c ||
    !isUuid(communityId) ||
    !isUuid(actor) ||
    !isUuid(c.id) ||
    c.id.toLowerCase() !== communityId.toLowerCase() ||
    !isUuid(c.ownerId) ||
    !isNativeCommunityName(c.name) ||
    typeof c.slug !== 'string' ||
    !c.slug.trim() ||
    (c.visibility !== 'PUBLIC' && c.visibility !== 'PRIVATE' && c.visibility !== 'RESTRICTED') ||
    (c.viewerRole != null && !role(c.viewerRole)) ||
    !count(c.memberCount) ||
    !count(c.postCount) ||
    typeof c.approvalRequired !== 'boolean' ||
    typeof c.postApprovalRequired !== 'boolean' ||
    typeof c.viewerBanned !== 'boolean' ||
    typeof c.viewerRequestPending !== 'boolean' ||
    typeof c.canRead !== 'boolean' ||
    typeof c.quarantined !== 'boolean' ||
    !instantKey(c.createdAt) ||
    (c.viewerRole === 'OWNER' && c.ownerId.toLowerCase() !== actor.toLowerCase()) ||
    (c.ownerId.toLowerCase() === actor.toLowerCase() && c.viewerRole !== 'OWNER') ||
    (c.viewerRole != null && (c.viewerBanned || c.viewerRequestPending))
  )
    return null;
  const presentation = checkedPresentation(c, communityId, actor);
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    visibility: c.visibility,
    viewerRole: role(c.viewerRole) ? c.viewerRole : null,
    memberCount: c.memberCount,
    postCount: c.postCount,
    approvalRequired: c.approvalRequired,
    postApprovalRequired: c.postApprovalRequired,
    ...(presentation ? { presentation } : {}),
  };
}
interface JoinRow {
  id: string;
  userId: string;
  handle?: string;
  displayName?: string;
  message?: string;
  createdAt: string;
}
interface JoinPage {
  items: JoinRow[];
  nextCursor: string | null;
}
export function checkedJoinQueue(raw: unknown, communityId: string): JoinPage | null {
  const page = object(raw);
  if (
    !isUuid(communityId) ||
    !Array.isArray(page?.items) ||
    page.items.length > QUEUE_LIMIT ||
    (page.nextCursor != null && !validScheduledCursor(page.nextCursor)) ||
    (page.totalCount != null && (!count(page.totalCount) || page.totalCount < page.items.length))
  )
    return null;
  const items: JoinRow[] = [];
  const seen = new Set<string>();
  const applicants = new Set<string>();
  let previousTime: string | null = null,
    previousId: string | null = null;
  for (const value of page.items as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !isUuid(row.communityId) ||
      row.communityId.toLowerCase() !== communityId.toLowerCase() ||
      !isUuid(row.userId) ||
      applicants.has(row.userId.toLowerCase()) ||
      row.state !== 'PENDING' ||
      row.decidedBy != null ||
      row.decidedAt != null ||
      typeof row.createdAt !== 'string' ||
      !optionalString(row.handle) ||
      !optionalString(row.displayName) ||
      !optionalString(row.message)
    )
      return null;
    const time = instantKey(row.createdAt),
      id = row.id.toLowerCase();
    if (
      time === null ||
      (previousTime !== null &&
        (time < previousTime || (time === previousTime && previousId !== null && id <= previousId)))
    )
      return null;
    seen.add(id);
    applicants.add(row.userId.toLowerCase());
    previousTime = time;
    previousId = id;
    items.push({
      id: row.id,
      userId: row.userId,
      createdAt: row.createdAt,
      ...(typeof row.handle === 'string' ? { handle: row.handle } : {}),
      ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}),
      ...(typeof row.message === 'string' ? { message: row.message } : {}),
    });
  }
  return { items, nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : null };
}
interface HeldRow {
  attachments: PostMediaRead;
  id: string;
  authorId: string;
  authorHandle?: string;
  authorDisplayName?: string;
  body: string;
  createdAt: string;
}
export function checkedHeldQueue(
  raw: unknown,
  communityId: string,
  actor: string,
): HeldRow[] | null {
  if (!isUuid(communityId) || !isUuid(actor) || !Array.isArray(raw) || raw.length > QUEUE_LIMIT)
    return null;
  const rows: HeldRow[] = [];
  const seen = new Set<string>();
  let previousTime: string | null = null;
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !isUuid(row.communityId) ||
      row.communityId.toLowerCase() !== communityId.toLowerCase() ||
      row.state !== 'PENDING_APPROVAL' ||
      row.pendingApproval !== true ||
      row.scheduledFor != null ||
      row.archivedAt != null ||
      row.authorPage != null ||
      !isUuid(row.authorId) ||
      typeof row.isOwn !== 'boolean' ||
      row.isOwn !== (row.authorId.toLowerCase() === actor.toLowerCase()) ||
      !optionalString(row.authorHandle) ||
      !optionalString(row.authorDisplayName) ||
      !optionalString(row.body) ||
      typeof row.createdAt !== 'string'
    )
      return null;
    const time = instantKey(row.createdAt);
    if (time === null || (previousTime !== null && time < previousTime)) return null;
    seen.add(row.id.toLowerCase());
    previousTime = time;
    rows.push({
      id: row.id,
      authorId: row.authorId,
      body: row.body ?? '',
      attachments: checkedPostMedia(row.media),
      createdAt: row.createdAt,
      ...(typeof row.authorHandle === 'string' ? { authorHandle: row.authorHandle } : {}),
      ...(typeof row.authorDisplayName === 'string'
        ? { authorDisplayName: row.authorDisplayName }
        : {}),
    });
  }
  return rows;
}
type Read<T> = { status: 'ready'; value: T } | { status: 'denied' | 'unavailable' };
export type CommunityRead =
  | {
      status: 'ready';
      community: CommunityDetails;
      requests: Read<JoinPage>;
      pending: Read<HeldRow[]>;
    }
  | { status: 'missing' | 'denied' | 'unavailable' };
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
export async function readCommunity(
  communityId: unknown,
  joinCursor?: unknown,
): Promise<CommunityRead> {
  if (!isUuid(communityId)) return { status: 'missing' };
  let actor: string;
  let community: CommunityDetails;
  const path = `/api/v1/communities/${encodeURIComponent(communityId)}`;
  try {
    const currentActor = ownAuthorId(await api<unknown>('/api/v1/users/me', read));
    if (!currentActor) return { status: 'unavailable' };
    actor = currentActor;
    const currentCommunity = checkedCommunity(await api<unknown>(path, read), communityId, actor);
    if (!currentCommunity) return { status: 'unavailable' };
    community = currentCommunity;
    if (community.viewerRole !== 'OWNER' && community.viewerRole !== 'MODERATOR')
      return { status: 'denied' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.status === 404 || error.status === 400) return { status: 'missing' };
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
  const query = new URLSearchParams({ limit: String(QUEUE_LIMIT) });
  if (typeof joinCursor === 'string' && validScheduledCursor(joinCursor))
    query.set('cursor', joinCursor);
  const [requests, pending] = await Promise.all([
    joinCursor != null && !validScheduledCursor(joinCursor)
      ? Promise.resolve({ status: 'unavailable' } as const)
      : section(path + '/join-requests?' + query.toString(), (raw) => {
          const page = checkedJoinQueue(raw, communityId);
          return page && (page.nextCursor === null || page.nextCursor !== joinCursor) ? page : null;
        }),
    section(
      `/api/v1/posts/community/${encodeURIComponent(communityId)}/pending?limit=${QUEUE_LIMIT}`,
      (raw) => checkedHeldQueue(raw, communityId, actor),
    ),
  ]);
  return { status: 'ready', community, requests, pending };
}
