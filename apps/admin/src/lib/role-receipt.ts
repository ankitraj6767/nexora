import type { Role, RoleGrant } from './types';

/** The role route binds the subject; its JSON body does not echo that user ID. */
export type ConfirmedRoleChange =
  | { userId: string; role: Role; grant: RoleGrant }
  | { userId: string; role: Role; grant: null };

type SnapshotChange = { grant?: RoleGrant | null; previousId?: string; retired: readonly string[] };
export type RoleView = { userId: string; changes: Partial<Record<Role, SnapshotChange>> };

const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function checkedGrant(
  raw: unknown,
  role: Role,
  justification: string,
  expiresAt: string | undefined,
): RoleGrant | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const expiry = value.expiresAt;
  if (
    value.role !== role ||
    value.active !== true ||
    typeof value.grantId !== 'string' ||
    !UUID.test(value.grantId) ||
    typeof value.grantedBy !== 'string' ||
    !UUID.test(value.grantedBy) ||
    typeof value.grantedAt !== 'string' ||
    !UTC_INSTANT.test(value.grantedAt) ||
    !Number.isFinite(Date.parse(value.grantedAt)) ||
    value.justification !== justification ||
    (expiresAt
      ? typeof expiry !== 'string' ||
        !UTC_INSTANT.test(expiry) ||
        Date.parse(expiry) !== Date.parse(expiresAt) ||
        /\.\d{3}\d*[1-9]\d*Z$/.test(expiry)
      : expiry !== null && expiry !== undefined)
  ) {
    return null;
  }
  return {
    role,
    active: true,
    grantId: value.grantId,
    grantedBy: value.grantedBy,
    grantedAt: value.grantedAt,
    justification,
    ...(typeof expiry === 'string' ? { expiresAt: expiry } : {}),
  };
}

export function checkedRevocation(raw: unknown, role: Role): boolean {
  if (typeof raw !== 'object' || raw === null) return false;
  const result = raw as Record<string, unknown>;
  return result.role === role && result.revoked === true;
}

export function recordRoleChange(
  view: RoleView,
  userId: string,
  role: Role,
  change: ConfirmedRoleChange,
  source: readonly RoleGrant[],
  visibleGrantId?: string,
): RoleView {
  if (
    change.userId !== userId ||
    change.role !== role ||
    (change.grant && change.grant.role !== role)
  ) {
    return view;
  }
  const previousId = source.find((row) => row.role === role)?.grantId;
  const changes = view.userId === userId ? view.changes : {};
  const prior = changes[role];
  const retired = new Set(prior?.retired);
  if (!change.grant) {
    if (previousId) retired.add(previousId);
    if (visibleGrantId) retired.add(visibleGrantId);
    if (prior?.grant) retired.add(prior.grant.grantId);
  }
  return {
    userId,
    changes: { ...changes, [role]: { grant: change.grant, previousId, retired: [...retired] } },
  };
}

/**
 * A grant receipt bridges the old snapshot only. Once a different same-role row is read (including
 * the acknowledged grant itself), the normal snapshot owns that role again. Revocation stays hidden
 * for this mounted subject until a later confirmed local grant or a fresh full page load.
 */
export function adoptRoleSnapshot(
  view: RoleView,
  userId: string,
  source: readonly RoleGrant[],
): RoleView {
  if (view.userId !== userId) return view;
  let changes = view.changes;
  for (const role of Object.keys(view.changes) as Role[]) {
    const change = view.changes[role];
    const currentId = source.find((row) => row.role === role)?.grantId;
    if (
      change?.grant &&
      currentId !== change.previousId &&
      (!currentId || !change.retired.includes(currentId))
    ) {
      if (changes === view.changes) changes = { ...changes };
      if (change.retired.length) changes[role] = { retired: change.retired };
      else delete changes[role];
    }
  }
  return changes === view.changes ? view : { userId, changes };
}

export function visibleRoleGrants(
  source: readonly RoleGrant[],
  userId: string,
  view: RoleView,
): readonly RoleGrant[] {
  const { changes } = adoptRoleSnapshot(view, userId, source);
  if (view.userId !== userId) return source;
  const fresh = Object.values(changes).flatMap(({ grant }) => (grant ? [grant] : []));
  const unchanged = source.filter((row) => {
    const change = changes[row.role];
    return !change || (change.grant === undefined && !change.retired.includes(row.grantId));
  });
  return [...fresh, ...unchanged];
}
