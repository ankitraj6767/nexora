import type { Approval, Role } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const APPROVAL_ROLES: readonly Role[] = ['TRUST_SAFETY_ADMIN', 'ADMIN', 'SUPER_ADMIN'];
export type ApprovalVerb = 'approve' | 'reject' | 'cancel';
function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export function pendingApproval(raw: unknown): Approval | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Approval;
  if (
    !isUuid(a.id) ||
    !isUuid(a.targetUserId) ||
    !isUuid(a.requesterId) ||
    a.requesterId === a.targetUserId ||
    a.status !== 'PENDING' ||
    !instant(a.createdAt) ||
    !instant(a.expiresAt) ||
    Date.parse(a.expiresAt) <= Date.parse(a.createdAt) ||
    typeof a.justification !== 'string' ||
    !a.justification.trim() ||
    a.deciderId != null ||
    a.decidedAt != null ||
    a.decisionNote != null ||
    a.executedAt != null
  )
    return null;
  if (a.action === 'ROLE_GRANT') {
    if (
      !a.role ||
      !APPROVAL_ROLES.includes(a.role) ||
      a.scope !== `ROLE_GRANT:${a.role}` ||
      (a.grantExpiresAt != null && !instant(a.grantExpiresAt)) ||
      (a.role === 'SUPER_ADMIN' && !a.grantExpiresAt)
    )
      return null;
  } else if (
    a.action !== 'ACCOUNT_BAN' ||
    a.scope !== 'ACCOUNT_BAN' ||
    a.role != null ||
    a.grantExpiresAt != null
  )
    return null;
  return a;
}
function sameTarget(a: Approval, b: Approval): boolean {
  return (
    a.id === b.id &&
    a.action === b.action &&
    a.scope === b.scope &&
    a.targetUserId === b.targetUserId &&
    a.requesterId === b.requesterId &&
    a.justification === b.justification &&
    a.createdAt === b.createdAt &&
    a.expiresAt === b.expiresAt &&
    (a.role ?? null) === (b.role ?? null) &&
    (a.grantExpiresAt ?? null) === (b.grantExpiresAt ?? null)
  );
}
export function permittedActor(target: Approval, actor: string, verb: ApprovalVerb): boolean {
  if (!isUuid(actor)) return false;
  if (verb === 'cancel') return actor === target.requesterId;
  // The service permits a non-requester to reject; approving must additionally never be self-grant or self-ban.
  return actor !== target.requesterId && (verb !== 'approve' || actor !== target.targetUserId);
}
export function exactPending(raw: unknown, displayed: Approval): Approval | null {
  const fresh = pendingApproval(raw);
  return fresh && sameTarget(fresh, displayed) ? fresh : null;
}
export function exactDecision(
  raw: unknown,
  before: Approval,
  actor: string,
  verb: ApprovalVerb,
  note: string,
): Approval | null {
  if (!raw || typeof raw !== 'object') return null;
  const after = raw as Approval;
  const status = { approve: 'APPROVED', reject: 'REJECTED', cancel: 'CANCELLED' }[verb];
  if (
    !sameTarget(after, before) ||
    after.status !== status ||
    !instant(after.decidedAt) ||
    Date.parse(after.decidedAt) < Date.parse(before.createdAt) ||
    Date.parse(after.decidedAt) >= Date.parse(before.expiresAt) ||
    after.decisionNote !== note ||
    (verb === 'cancel' ? after.deciderId != null : after.deciderId !== actor)
  )
    return null;
  return (
    verb === 'approve'
      ? instant(after.executedAt) && after.executedAt === after.decidedAt
      : after.executedAt == null
  )
    ? after
    : null;
}
export function exactCreation(
  raw: unknown,
  actor: string,
  target: string,
  action: Approval['action'],
  reason: string,
  role?: Role,
  expiry?: string,
): Approval | null {
  const result = pendingApproval(raw);
  if (
    result?.requesterId !== actor ||
    result.targetUserId !== target ||
    result.action !== action ||
    result.justification !== reason ||
    (result.role ?? null) !== (role ?? null)
  )
    return null;
  const actualExpiry = result.grantExpiresAt;
  return (
    expiry
      ? instant(actualExpiry) && Date.parse(actualExpiry) === Date.parse(expiry)
      : actualExpiry == null
  )
    ? result
    : null;
}
