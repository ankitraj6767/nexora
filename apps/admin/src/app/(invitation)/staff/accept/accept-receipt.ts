import type { Role, StaffInvitationAccepted } from '@/lib/types';
import { isUuid } from '@/lib/validate';

const INVITABLE: readonly Role[] = [
  'SUPPORT',
  'MODERATOR',
  'SENIOR_MODERATOR',
  'TRUST_SAFETY_ADMIN',
  'ANALYST',
  'OPERATIONS_ADMIN',
  'ADMIN',
];
/** Mirrors the actual approval rule, not an invitation user's permission to grant. */
const APPROVAL: readonly Role[] = ['TRUST_SAFETY_ADMIN', 'ADMIN'];
export function checkedAcceptance(input: unknown): StaffInvitationAccepted | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  if (
    typeof r.invitationId !== 'string' ||
    !isUuid(r.invitationId) ||
    typeof r.role !== 'string' ||
    !INVITABLE.includes(r.role as Role) ||
    Object.keys(r).some((key) => !['invitationId', 'role', 'outcome', 'approvalId'].includes(key))
  )
    return null;
  const role = r.role as Role;
  if (APPROVAL.includes(role)) {
    if (
      r.outcome !== 'APPROVAL_PENDING' ||
      typeof r.approvalId !== 'string' ||
      !isUuid(r.approvalId)
    )
      return null;
    return { invitationId: r.invitationId, role, outcome: r.outcome, approvalId: r.approvalId };
  }
  if (r.outcome !== 'GRANTED' || r.approvalId != null) return null;
  return { invitationId: r.invitationId, role, outcome: r.outcome };
}
