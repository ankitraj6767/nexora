'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { invitationRevocation, INVITATION_REVOCATION_UNCONFIRMED } from '@/lib/invitation-receipt';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { humanise, timestamp } from '@/lib/format';
import { GRANT_MAX_DAYS, INVITATION_EMAIL_MAX, JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { Role, StaffDisabled, StaffEnabled, StaffInvitation } from '@/lib/types';
import { grantExpiryOf, isUuid, looksLikeEmail } from '@/lib/validate';

/**
 * Staff-account writes: invite, revoke an invitation, disable and re-enable.
 *
 * Plain async functions rather than form actions, for the reason `users/[userId]/actions.ts` gives: each
 * sits behind a confirmation and the step-up-protected ones must be retried with the same arguments once
 * the reviewer re-enters a code.
 *
 * <h2>Every argument is re-checked</h2>
 * A Server Action is a public endpoint. The checks below mirror the server's so a malformed request is not
 * sent; the server remains the control — including the grant ceiling, which depends on the caller's roles.
 *
 * <h2>The justification goes in the header and, where the body has one, the body</h2>
 * The same text, so the access log and the audit row tell one story.
 */

/**
 * Roles an invitation can never carry: product roles are self-service, `SERVICE_ACCOUNT` is not a person,
 * and `SUPER_ADMIN` is break-glass (`StaffAccountService.requireInvitable`).
 */
const NEVER_INVITED: readonly Role[] = [
  'USER',
  'CREATOR',
  'BUSINESS',
  'SERVICE_ACCOUNT',
  'SUPER_ADMIN',
];

function justified(text: string): ActionResult | null {
  const trimmed = text.trim();
  if (trimmed.length < JUSTIFICATION_MIN) {
    return {
      error: `Write at least ${JUSTIFICATION_MIN} characters explaining why. This is recorded against your account.`,
    };
  }
  if (trimmed.length > REASON_MAX) {
    return { error: `Keep it under ${REASON_MAX} characters.` };
  }
  return null;
}

/**
 * Invites an email address to a staff role. `POST /admin/staff/invitations`.
 *
 * Step-up protected (15 minutes) and justification-required. The address is sent once and not kept: the
 * response carries only the masked hint, which is all the success message repeats.
 *
 * @param expiresOn `YYYY-MM-DD` for when the *granted role* lapses, or empty for no expiry. The link
 *   itself always lapses after seven days.
 */
export async function inviteStaff(
  email: string,
  role: Role,
  expiresOn: string,
  justification: string,
): Promise<ActionResult & { invitation?: StaffInvitation }> {
  const address = email.trim();
  if (!looksLikeEmail(address, INVITATION_EMAIL_MAX)) {
    return {
      error: "That doesn't look like an email address.",
      fieldErrors: { email: "That doesn't look like an email address." },
    };
  }
  if (NEVER_INVITED.includes(role)) {
    return { error: `${humanise(role)} can't be granted by invitation.` };
  }
  const expiry = grantExpiryOf(expiresOn, GRANT_MAX_DAYS);
  if ('error' in expiry) {
    return { error: expiry.error, fieldErrors: { expiresAt: expiry.error } };
  }
  const invalid = justified(justification);
  if (invalid) {
    return invalid;
  }
  const trimmed = justification.trim();
  let invitation: StaffInvitation;
  try {
    invitation = await api<StaffInvitation>('/api/v1/admin/staff/invitations', {
      method: 'POST',
      body: {
        email: address,
        role,
        justification: trimmed,
        ...(expiry.expiresAt ? { expiresAt: expiry.expiresAt } : {}),
      },
      justification: trimmed,
    });
  } catch (error) {
    return describeFailure(error, 'admin:staff:create');
  }
  revalidatePath('/staff');
  return {
    invitation,
    success: `Invitation for ${humanise(invitation.role)} sent to ${invitation.emailHint}. The link works until ${timestamp(invitation.expiresAt)}; the role is granted only when its owner accepts with a verified matching email and the factor the role needs.`,
  };
}

/** Withdraws a pending invitation; its link stops working at once. Not step-up protected. */
export async function revokeInvitation(
  invitationId: string,
  justification: string,
): Promise<ActionResult> {
  if (!isUuid(invitationId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = justified(justification);
  if (invalid) {
    return invalid;
  }
  try {
    const invitation = await api<unknown>(
      `/api/v1/admin/staff/invitations/${encodeURIComponent(invitationId)}`,
      { method: 'DELETE', justification: justification.trim() },
    );
    const confirmedInvitationRevocation = invitationRevocation(invitation, invitationId);
    if (!confirmedInvitationRevocation) return unconfirmedInvitationWithdrawal();
    revalidatePath('/staff');
    return {
      success: 'Invitation revoked. Its link no longer works.',
      confirmedInvitationRevocation: {
        ...confirmedInvitationRevocation,
        revokedAtLabel: timestamp(confirmedInvitationRevocation.revokedAt),
      },
    };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500)
      return unconfirmedInvitationWithdrawal();
    return describeFailure(error, 'admin:staff:create');
  }
}

function unconfirmedInvitationWithdrawal(): ActionResult {
  return {
    error: INVITATION_REVOCATION_UNCONFIRMED,
    invitationRevocationUnconfirmed: true,
  };
}

/**
 * Disables a staff account: every active staff role grant removed, every session ended.
 * `POST /admin/staff/{userId}/disable`, step-up protected and justification-required.
 */
export async function disableStaff(
  userId: string,
  justification: string,
): Promise<ActionResult & { disabled?: StaffDisabled }> {
  if (!isUuid(userId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = justified(justification);
  if (invalid) {
    return invalid;
  }
  let disabled: StaffDisabled;
  try {
    disabled = await api<StaffDisabled>(
      `/api/v1/admin/staff/${encodeURIComponent(userId)}/disable`,
      { method: 'POST', justification: justification.trim() },
    );
  } catch (error) {
    return describeFailure(error, 'admin:staff:disable');
  }
  revalidatePath(`/users/${userId}`);
  revalidatePath('/staff');
  return {
    disabled,
    success: `Staff access disabled: ${disabled.rolesRemoved.length} role(s) removed, ${disabled.sessionsRevoked} session(s) ended.`,
  };
}

/**
 * Re-enables a disabled staff account, restoring what the disable removed where a fresh grant would be
 * allowed. `POST /admin/staff/{userId}/enable`, step-up protected and justification-required.
 */
export async function enableStaff(
  userId: string,
  justification: string,
): Promise<ActionResult & { enabled?: StaffEnabled }> {
  if (!isUuid(userId)) {
    return { error: 'That is not a valid id.' };
  }
  const invalid = justified(justification);
  if (invalid) {
    return invalid;
  }
  let enabled: StaffEnabled;
  try {
    enabled = await api<StaffEnabled>(`/api/v1/admin/staff/${encodeURIComponent(userId)}/enable`, {
      method: 'POST',
      justification: justification.trim(),
    });
  } catch (error) {
    const failure = describeFailure(error, 'admin:staff:disable');
    // `404` here means there is no open disablement: the account was never disabled, or was re-enabled.
    return failure.code === 'NOT_FOUND'
      ? {
          ...failure,
          error:
            `${failure.error ?? ''} This account has no open staff disablement to lift.`.trim(),
        }
      : failure;
  }
  revalidatePath(`/users/${userId}`);
  revalidatePath('/staff');
  return {
    enabled,
    success: `Staff access re-enabled: ${enabled.restored.length} role(s) restored, ${enabled.pendingApprovals.length} waiting for approval, ${enabled.skipped.length} not restored.`,
  };
}
