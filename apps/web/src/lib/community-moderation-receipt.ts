import type { CommunityBanView, CommunityView, JoinRequestView } from './types';
import type { RosterRole } from './community-member-receipt';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type ModerationScope = {
  communityId: string;
  slug: string;
  viewerId: string;
  viewerRole: RosterRole;
};
export type JoinDecisionScope = ModerationScope & {
  requestId: string;
  userId: string;
  createdAt: string;
  cursor?: string;
};
export type UnbanScope = ModerationScope & {
  userId: string;
  createdAt: string;
  expiresAt: string | null;
  bannedBy: string | null;
  reason: string | null;
};
export function validModerationScope(scope: ModerationScope): boolean {
  return Boolean(
    scope &&
      typeof scope.communityId === 'string' &&
      UUID.test(scope.communityId) &&
      typeof scope.viewerId === 'string' &&
      UUID.test(scope.viewerId) &&
      typeof scope.slug === 'string' &&
      /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(scope.slug) &&
      ['OWNER', 'MODERATOR'].includes(scope.viewerRole),
  );
}
export function validJoinScope(scope: JoinDecisionScope): boolean {
  return (
    validModerationScope(scope) &&
    typeof scope.requestId === 'string' &&
    UUID.test(scope.requestId) &&
    typeof scope.userId === 'string' &&
    UUID.test(scope.userId) &&
    scope.userId !== scope.viewerId &&
    typeof scope.createdAt === 'string' &&
    Number.isFinite(Date.parse(scope.createdAt)) &&
    (scope.cursor === undefined ||
      (typeof scope.cursor === 'string' && scope.cursor.length <= 1024))
  );
}
export function validUnbanScope(scope: UnbanScope): boolean {
  return (
    validModerationScope(scope) &&
    typeof scope.userId === 'string' &&
    UUID.test(scope.userId) &&
    scope.userId !== scope.viewerId &&
    typeof scope.createdAt === 'string' &&
    Number.isFinite(Date.parse(scope.createdAt)) &&
    (scope.expiresAt === null ||
      (typeof scope.expiresAt === 'string' && Number.isFinite(Date.parse(scope.expiresAt)))) &&
    (scope.bannedBy === null ||
      (typeof scope.bannedBy === 'string' && UUID.test(scope.bannedBy))) &&
    (scope.reason === null || (typeof scope.reason === 'string' && scope.reason.length <= 500))
  );
}
export function exactModerationAuthority(
  scope: ModerationScope,
  community: CommunityView | undefined,
): boolean {
  return (
    community?.id === scope.communityId &&
    community.slug === scope.slug &&
    community.viewerRole === scope.viewerRole &&
    community.viewerBanned === false &&
    community.canRead === true &&
    typeof community.ownerId === 'string' &&
    UUID.test(community.ownerId) &&
    (scope.viewerRole === 'OWNER'
      ? community.ownerId === scope.viewerId
      : community.ownerId !== scope.viewerId)
  );
}
export function exactPendingRequest(scope: JoinDecisionScope, items: unknown): boolean {
  if (!Array.isArray(items)) return false;
  const matches = items.filter(
    (r: JoinRequestView | null) => r?.id === scope.requestId,
  ) as JoinRequestView[];
  return (
    matches.length === 1 &&
    matches[0]?.communityId === scope.communityId &&
    matches[0]?.userId === scope.userId &&
    matches[0]?.createdAt === scope.createdAt &&
    matches[0]?.state === 'PENDING'
  );
}
export function exactActiveBan(scope: UnbanScope, items: unknown): boolean {
  if (!Array.isArray(items)) return false;
  const matches = items.filter(
    (r: CommunityBanView | null) => r?.userId === scope.userId,
  ) as CommunityBanView[];
  return (
    matches.length === 1 &&
    matches[0]?.active === true &&
    matches[0]?.createdAt === scope.createdAt &&
    (matches[0]?.expiresAt ?? null) === scope.expiresAt &&
    (matches[0]?.bannedBy ?? null) === scope.bannedBy &&
    (matches[0]?.reason ?? null) === scope.reason
  );
}
