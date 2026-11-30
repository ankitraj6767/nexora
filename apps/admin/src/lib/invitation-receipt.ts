import type { StaffInvitation, StaffInvitationStatus } from './types';

export type LabeledInvitationRevocation = InvitationRevocation & { revokedAtLabel: string };

export type InvitationRevocation = { id: string; status: 'REVOKED'; revokedAt: string };

const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/** Use just the identity and terminal state from the bound DELETE, never address/token data. */
export function invitationRevocation(
  value: unknown,
  invitationId: string,
): InvitationRevocation | null {
  if (typeof value !== 'object' || value === null) return null;
  const result = value as Record<string, unknown>;
  if (
    result.id !== invitationId ||
    result.status !== 'REVOKED' ||
    typeof result.revokedAt !== 'string' ||
    !UTC_INSTANT.test(result.revokedAt) ||
    !Number.isFinite(Date.parse(result.revokedAt))
  ) {
    return null;
  }
  return { id: invitationId, status: 'REVOKED', revokedAt: result.revokedAt };
}

export const INVITATION_REVOCATION_UNCONFIRMED =
  'We could not confirm that the invitation was revoked. Reload invitations before another attempt.';

export function mergeInvitationRevocations<T extends StaffInvitation>(
  rows: readonly T[],
  filter: StaffInvitationStatus | undefined,
  receipts: ReadonlyMap<string, InvitationRevocation>,
): T[] {
  return rows.flatMap((row) => {
    const receipt = receipts.get(row.id);
    // A fresh server list is still authoritative; only replace an older exact pending/expired row.
    const current =
      receipt?.id === row.id && (row.status === 'PENDING' || row.status === 'EXPIRED')
        ? { ...row, status: receipt.status, revokedAt: receipt.revokedAt }
        : row;
    return !filter || current.status === filter ? [current] : [];
  });
}
