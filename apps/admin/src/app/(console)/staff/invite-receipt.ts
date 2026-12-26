import type { Role, StaffInvitation } from '@/lib/types';
import { INVITATION_TTL_DAYS } from '@/lib/limits';
import { isUuid } from '@/lib/validate';

function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
/** The server masks the normalised address; neither address nor token belongs in the receipt. */
export function invitationHint(email: string): string {
  const normalised = email.trim().toLowerCase();
  return `${normalised.charAt(0)}•••@${normalised.slice(normalised.indexOf('@') + 1)}`.slice(0, 80);
}
export function exactInvitation(
  raw: unknown,
  actor: string,
  email: string,
  role: Role,
  reason: string,
  grantExpiresAt?: string,
): StaffInvitation | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as StaffInvitation;
  if (
    !isUuid(value.id) ||
    value.invitedBy !== actor ||
    value.role !== role ||
    value.emailHint !== invitationHint(email) ||
    value.justification !== reason ||
    value.status !== 'PENDING' ||
    !instant(value.createdAt) ||
    !instant(value.expiresAt) ||
    Date.parse(value.expiresAt) - Date.parse(value.createdAt) !==
      INVITATION_TTL_DAYS * 86_400_000 ||
    (grantExpiresAt
      ? !instant(value.grantExpiresAt) ||
        Date.parse(value.grantExpiresAt) !== Date.parse(grantExpiresAt)
      : value.grantExpiresAt != null) ||
    value.acceptedAt != null ||
    value.acceptedUserId != null ||
    value.approvalId != null ||
    value.revokedAt != null
  )
    return null;
  return {
    id: value.id,
    emailHint: value.emailHint,
    role: value.role,
    invitedBy: value.invitedBy,
    justification: value.justification,
    status: 'PENDING',
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    grantExpiresAt: value.grantExpiresAt ?? undefined,
  };
}
