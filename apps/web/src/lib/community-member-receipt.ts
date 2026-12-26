import type { CommunityMemberView, CommunityView } from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/;
export type RosterRole = 'OWNER' | 'MODERATOR';
export type SelectedRole = 'MEMBER' | 'MODERATOR';
export type MemberScope = {
  communityId: string;
  slug: string;
  viewerId: string;
  viewerRole: RosterRole;
  memberId: string;
  memberRole: SelectedRole;
  memberHandle: string | null;
  joinedAt: string;
  cursor?: string;
};
export type MemberCommand =
  | { kind: 'role'; role: SelectedRole }
  | { kind: 'remove' | 'ban'; reason: string };
export function validMemberCommand(
  scope: MemberScope,
  command: MemberCommand,
): MemberCommand | null {
  if (
    !scope ||
    !command ||
    ![scope.communityId, scope.viewerId, scope.memberId].every(
      (v) => typeof v === 'string' && UUID.test(v),
    ) ||
    scope.viewerId === scope.memberId ||
    typeof scope.slug !== 'string' ||
    !SLUG.test(scope.slug) ||
    !['OWNER', 'MODERATOR'].includes(scope.viewerRole) ||
    !['MEMBER', 'MODERATOR'].includes(scope.memberRole) ||
    (scope.viewerRole === 'MODERATOR' && scope.memberRole !== 'MEMBER') ||
    (scope.memberHandle !== null &&
      (typeof scope.memberHandle !== 'string' || !scope.memberHandle.trim())) ||
    typeof scope.joinedAt !== 'string' ||
    !Number.isFinite(Date.parse(scope.joinedAt)) ||
    (scope.cursor !== undefined && (typeof scope.cursor !== 'string' || scope.cursor.length > 1024))
  )
    return null;
  if (command.kind === 'role')
    return scope.viewerRole === 'OWNER' &&
      ['MEMBER', 'MODERATOR'].includes(command.role) &&
      command.role !== scope.memberRole
      ? { kind: 'role', role: command.role }
      : null;
  if (
    (command.kind !== 'remove' && command.kind !== 'ban') ||
    typeof command.reason !== 'string' ||
    command.reason.trim().length > 500
  )
    return null;
  return { kind: command.kind, reason: command.reason.trim() };
}
export function exactRosterAuthority(scope: MemberScope, current: CommunityView | undefined) {
  return (
    current?.id === scope.communityId &&
    current.slug === scope.slug &&
    current.viewerRole === scope.viewerRole &&
    current.viewerBanned === false &&
    current.canRead === true &&
    typeof current.ownerId === 'string' &&
    UUID.test(current.ownerId) &&
    (scope.viewerRole === 'OWNER'
      ? current.ownerId === scope.viewerId
      : current.ownerId !== scope.viewerId)
  );
}
export function exactSelectedMember(scope: MemberScope, items: unknown): boolean {
  if (!Array.isArray(items)) return false;
  const matches = items.filter(
    (row: CommunityMemberView | null) => row?.userId === scope.memberId,
  ) as CommunityMemberView[];
  return (
    matches.length === 1 &&
    matches[0]?.role === scope.memberRole &&
    (matches[0]?.handle ?? null) === scope.memberHandle &&
    matches[0]?.joinedAt === scope.joinedAt
  );
}
