import { STAFF_ROLES, type Role, type StaffDisabled, type StaffEnabled } from '@/lib/types';
import { isUuid } from '@/lib/validate';

const ALL_ROLES: readonly Role[] = [
  'USER',
  'CREATOR',
  'BUSINESS',
  'SERVICE_ACCOUNT',
  ...STAFF_ROLES,
];
function staffRoles(raw: unknown): Role[] | null {
  if (!Array.isArray(raw)) return null;
  const result: Role[] = [];
  for (const role of raw) {
    if (
      typeof role !== 'string' ||
      !STAFF_ROLES.includes(role as Role) ||
      result.includes(role as Role)
    )
      return null;
    result.push(role as Role);
  }
  return result;
}
export function sameRoles(a: readonly Role[], b: readonly Role[]): boolean {
  return a.length === b.length && a.every((role) => b.includes(role));
}
export function displayedRoles(raw: unknown): Role[] | null {
  return staffRoles(raw);
}
export function currentRoles(raw: unknown, userId: string): Role[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const detail = raw as { account?: { userId?: string }; roles?: unknown };
  if (detail.account?.userId !== userId || !Array.isArray(detail.roles)) return null;
  const roles: Role[] = [];
  for (const value of detail.roles) {
    if (!value || typeof value !== 'object') return null;
    const grant = value as { role?: Role; active?: boolean; expiresAt?: string };
    if (
      !grant.role ||
      !ALL_ROLES.includes(grant.role) ||
      typeof grant.active !== 'boolean' ||
      (grant.expiresAt != null &&
        (typeof grant.expiresAt !== 'string' || !Number.isFinite(Date.parse(grant.expiresAt))))
    )
      return null;
    if (
      grant.active &&
      STAFF_ROLES.includes(grant.role) &&
      (!grant.expiresAt || Date.parse(grant.expiresAt) > Date.now()) &&
      !roles.includes(grant.role)
    )
      roles.push(grant.role);
  }
  return roles;
}
export function disabledReceipt(raw: unknown, userId: string): StaffDisabled | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as StaffDisabled;
  const roles = staffRoles(value.rolesRemoved);
  if (
    value.userId !== userId ||
    !roles ||
    !Number.isInteger(value.sessionsRevoked) ||
    value.sessionsRevoked < 0 ||
    value.sessionsRevoked > 2147483647
  )
    return null;
  return { userId, rolesRemoved: roles, sessionsRevoked: value.sessionsRevoked };
}
export function enabledReceipt(raw: unknown, userId: string): StaffEnabled | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as StaffEnabled;
  const restored = staffRoles(value.restored);
  if (
    value.userId !== userId ||
    !restored ||
    restored.some((role) => ['TRUST_SAFETY_ADMIN', 'ADMIN', 'SUPER_ADMIN'].includes(role)) ||
    !Array.isArray(value.pendingApprovals) ||
    value.pendingApprovals.some((id) => !isUuid(id)) ||
    new Set(value.pendingApprovals).size !== value.pendingApprovals.length ||
    !Array.isArray(value.skipped) ||
    value.skipped.some(
      (note) =>
        typeof note !== 'string' ||
        note.length > 1024 ||
        !STAFF_ROLES.some((role) => note.startsWith(`${role}: `)),
    )
  )
    return null;
  return {
    userId,
    restored,
    pendingApprovals: [...value.pendingApprovals],
    skipped: [...value.skipped],
  };
}
