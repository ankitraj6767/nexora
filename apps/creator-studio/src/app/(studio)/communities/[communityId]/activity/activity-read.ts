import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { isUuid } from '../../../content/post-receipt';
import { instantKey } from '../../../content/scheduled/scheduled-receipt';
import { validScheduledCursor } from '../../../content/scheduled/scheduled-list';
import { readOwnScope } from '../../../pages/managed-pages-read';
import { checkedCommunity } from '../community-read';
import { communityDisplayName } from '../presentation-receipt';
const LIMIT = 20;
const ACTION_TARGET = {
  MEMBER_REMOVED: 'MEMBER',
  MEMBER_BANNED: 'MEMBER',
  MEMBER_UNBANNED: 'MEMBER',
  ROLE_ASSIGNED: 'MEMBER',
  JOIN_REQUEST_APPROVED: 'JOIN_REQUEST',
  JOIN_REQUEST_DENIED: 'JOIN_REQUEST',
  RULE_ADDED: 'RULE',
  RULE_UPDATED: 'RULE',
  RULE_REMOVED: 'RULE',
  ANNOUNCEMENT_POSTED: 'ANNOUNCEMENT',
  ANNOUNCEMENT_REMOVED: 'ANNOUNCEMENT',
  SETTINGS_UPDATED: 'COMMUNITY',
  OWNERSHIP_TRANSFERRED: 'MEMBER',
  POST_PINNED: 'POST',
  POST_UNPINNED: 'POST',
  POST_REMOVED: 'POST',
} as const;
type Action = keyof typeof ACTION_TARGET;
type Target = (typeof ACTION_TARGET)[Action];
type Role = 'OWNER' | 'MODERATOR' | 'MEMBER';
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function date(raw: unknown): raw is string {
  return typeof raw === 'string' && instantKey(raw) !== null;
}
function optionalText(raw: unknown): raw is string | null | undefined {
  return raw == null || typeof raw === 'string';
}
function role(raw: unknown): raw is Role {
  return raw === 'OWNER' || raw === 'MODERATOR' || raw === 'MEMBER';
}
export type LogBoundary = { createdAt: string; id: string };
export function logBoundary(before: unknown, id: unknown): LogBoundary | null {
  return date(before) && isUuid(id) ? { createdAt: before, id } : null;
}
export interface LogRow {
  id: string;
  actorId: string;
  action: Action;
  targetType?: Target;
  targetId?: string;
  reason?: string;
  createdAt: string;
}
export function checkedLog(
  raw: unknown,
  communityId: string,
  boundary: LogBoundary | null,
): LogRow[] | null {
  if (!isUuid(communityId) || !Array.isArray(raw) || raw.length > LIMIT) return null;
  const rows: LogRow[] = [];
  const seen = new Set<string>();
  let previousTime = boundary ? instantKey(boundary.createdAt) : null,
    previousId = boundary?.id.toLowerCase() ?? null;
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.id) ||
      seen.has(row.id.toLowerCase()) ||
      !isUuid(row.actorId) ||
      typeof row.action !== 'string' ||
      !Object.hasOwn(ACTION_TARGET, row.action) ||
      (row.targetType == null
        ? row.targetId != null
        : row.targetType !== ACTION_TARGET[row.action as Action] ||
          !isUuid(row.targetId) ||
          (row.targetType === 'COMMUNITY' &&
            row.targetId.toLowerCase() !== communityId.toLowerCase())) ||
      !optionalText(row.reason) ||
      (typeof row.reason === 'string' && row.reason.length > 500) ||
      !date(row.createdAt)
    )
      return null;
    const time = instantKey(row.createdAt),
      id = row.id.toLowerCase();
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
      id: row.id,
      actorId: row.actorId,
      action: row.action as Action,
      ...(typeof row.targetType === 'string' && isUuid(row.targetId)
        ? { targetType: row.targetType as Target, targetId: row.targetId }
        : {}),
      createdAt: row.createdAt,
      ...(typeof row.reason === 'string' ? { reason: row.reason } : {}),
    });
  }
  return rows;
}
export interface MemberRow {
  userId: string;
  role: Role;
  joinedAt: string;
  handle?: string;
  displayName?: string;
}
interface RosterPage {
  items: MemberRow[];
  nextCursor: string | null;
}
export function checkedRoster(
  raw: unknown,
  actor: string,
  owner: string,
  currentRole: 'OWNER' | 'MODERATOR',
): RosterPage | null {
  const page = object(raw);
  if (
    !isUuid(actor) ||
    !isUuid(owner) ||
    !Array.isArray(page?.items) ||
    page.items.length > LIMIT ||
    (page.nextCursor != null && !validScheduledCursor(page.nextCursor)) ||
    (page.totalCount != null &&
      (typeof page.totalCount !== 'number' ||
        !Number.isSafeInteger(page.totalCount) ||
        page.totalCount < page.items.length))
  )
    return null;
  const items: MemberRow[] = [];
  const seen = new Set<string>();
  let previousTime: string | null = null,
    previousId: string | null = null;
  for (const value of page.items as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.userId) ||
      seen.has(row.userId.toLowerCase()) ||
      !role(row.role) ||
      (row.role === 'OWNER') !== (row.userId.toLowerCase() === owner.toLowerCase()) ||
      (row.userId.toLowerCase() === actor.toLowerCase() && row.role !== currentRole) ||
      !optionalText(row.handle) ||
      !optionalText(row.displayName) ||
      !date(row.joinedAt)
    )
      return null;
    const time = instantKey(row.joinedAt),
      id = row.userId.toLowerCase();
    if (
      time === null ||
      (previousTime !== null &&
        (time > previousTime || (time === previousTime && previousId !== null && id >= previousId)))
    )
      return null;
    seen.add(id);
    previousTime = time;
    previousId = id;
    items.push({
      userId: row.userId,
      role: row.role,
      joinedAt: row.joinedAt,
      ...(typeof row.handle === 'string' ? { handle: row.handle } : {}),
      ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}),
    });
  }
  return { items, nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : null };
}
type Read<T> = { status: 'ready'; value: T } | { status: 'denied' | 'unavailable' };
export type ActivityRead =
  | {
      status: 'ready';
      communityId: string;
      name: string;
      log: Read<LogRow[]>;
      roster: Read<RosterPage>;
    }
  | { status: 'missing' | 'denied' | 'unavailable' };
const read = { expectedStatus: 200, cache: 'no-store' as const };
async function section<T>(path: string, validate: (raw: unknown) => T | null): Promise<Read<T>> {
  try {
    const value = validate(await api<unknown>(path, read));
    return value !== null ? { status: 'ready', value } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
export async function readActivity(
  communityId: unknown,
  rosterCursor: unknown,
  before: unknown,
  beforeId: unknown,
): Promise<ActivityRead> {
  if (!isUuid(communityId)) return { status: 'missing' };
  const own = await readOwnScope();
  if (own.status !== 'ready') return { status: own.status };
  const actor = own.value.actor;
  let community: NonNullable<ReturnType<typeof checkedCommunity>>, owner: string;
  const path = `/api/v1/communities/${encodeURIComponent(communityId)}`;
  try {
    const raw = object(await api<unknown>(path, read));
    const current = checkedCommunity(raw, communityId, actor);
    if (!current || !isUuid(raw?.ownerId)) return { status: 'unavailable' };
    community = current;
    owner = raw.ownerId;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.status === 404 || error.status === 400) return { status: 'missing' };
    }
    return { status: 'unavailable' };
  }
  if (community.viewerRole !== 'OWNER' && community.viewerRole !== 'MODERATOR')
    return { status: 'denied' };
  const currentRole = community.viewerRole;
  const logQuery = new URLSearchParams({ limit: String(LIMIT) }),
    rosterQuery = new URLSearchParams({ limit: String(LIMIT) });
  const boundary = logBoundary(before, beforeId);
  if (boundary) {
    logQuery.set('before', boundary.createdAt);
    logQuery.set('beforeId', boundary.id);
  }
  if (validScheduledCursor(rosterCursor)) rosterQuery.set('cursor', rosterCursor);
  const [log, roster] = await Promise.all([
    (before != null || beforeId != null) && !boundary
      ? Promise.resolve({ status: 'unavailable' } as const)
      : section(path + '/moderation-log?' + logQuery.toString(), (raw) =>
          checkedLog(raw, communityId, boundary),
        ),
    rosterCursor != null && !validScheduledCursor(rosterCursor)
      ? Promise.resolve({ status: 'unavailable' } as const)
      : section(path + '/members?' + rosterQuery.toString(), (raw) => {
          const page = checkedRoster(raw, actor, owner, currentRole);
          return page && (page.nextCursor === null || page.nextCursor !== rosterCursor)
            ? page
            : null;
        }),
  ]);
  return {
    status: 'ready',
    communityId: community.id,
    name: communityDisplayName(community.name, community.slug),
    log,
    roster,
  };
}
export function activityHref(
  communityId: string,
  rosterCursor: unknown,
  boundary: LogBoundary | null,
): string {
  const query = new URLSearchParams();
  if (validScheduledCursor(rosterCursor)) query.set('rosterCursor', rosterCursor);
  if (boundary) {
    query.set('before', boundary.createdAt);
    query.set('beforeId', boundary.id);
  }
  return (
    '/communities/' +
    encodeURIComponent(communityId) +
    '/activity' +
    (query.size ? '?' + query.toString() : '')
  );
}
export function olderLog(rows: LogRow[]): LogBoundary | null {
  const last = rows.length === LIMIT ? rows.at(-1) : undefined;
  return last ? { id: last.id, createdAt: last.createdAt } : null;
}
