import { STAFF_ROLES, type Role, type RoleDescription, type RoleGrant } from '@/lib/types';

/**
 * Reading a set of role grants the way the staff routes do. Display decisions only — the server
 * re-derives all of it on every write.
 */

/** Grants that confer anything right now: active, and not past their expiry. */
export function liveGrants(grants: RoleGrant[], now = Date.now()): RoleGrant[] {
  return grants.filter(
    (grant) => grant.active && (!grant.expiresAt || new Date(grant.expiresAt).getTime() > now),
  );
}

/** The live staff roles in a set of grants — what `StaffAccountService.disable` would remove. */
export function activeStaffRoles(grants: RoleGrant[], now = Date.now()): Role[] {
  return [
    ...new Set(
      liveGrants(grants, now)
        .map((grant) => grant.role)
        .filter((role) => STAFF_ROLES.includes(role)),
    ),
  ];
}

/**
 * What the caller could invite to, and whether they can invite at all, from the permission matrix and
 * their own grants.
 *
 * Mirrors `StaffAccountService.requireInvitable` (a staff role, not break-glass) and `requireWithinCeiling`
 * (strictly below the caller's highest rank). The caller's rank is taken from their live grants; the server
 * uses the principal's, which is the same set.
 */
export function invitationStanding(
  matrix: RoleDescription[],
  ownGrants: RoleGrant[],
): { canInvite: boolean; invitable: RoleDescription[] } {
  const held = new Set(liveGrants(ownGrants).map((grant) => grant.role));
  const heldDescriptions = matrix.filter((description) => held.has(description.role));
  const highest = Math.max(...heldDescriptions.map((description) => description.rank), -1);
  const canInvite = heldDescriptions.some((description) =>
    description.permissions.includes('admin:staff:create'),
  );
  const invitable = matrix
    .filter(
      (description) =>
        description.staff &&
        description.kind.toUpperCase() !== 'BREAK_GLASS' &&
        description.role !== 'SUPER_ADMIN' &&
        description.rank < highest,
    )
    .sort((a, b) => a.rank - b.rank);
  return { canInvite, invitable };
}
