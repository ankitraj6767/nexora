'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { invitationRevocation, INVITATION_REVOCATION_UNCONFIRMED } from '@/lib/invitation-receipt';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { humanise, timestamp } from '@/lib/format';
import { GRANT_MAX_DAYS, INVITATION_EMAIL_MAX, JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ProfileView, Role, StaffDisabled, StaffEnabled, StaffInvitation } from '@/lib/types';
import { exactInvitation } from './invite-receipt';
import {
  currentRoles,
  displayedRoles,
  sameRoles,
  disabledReceipt,
  enabledReceipt,
} from './access-receipt';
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
  if (
    typeof email !== 'string' ||
    typeof justification !== 'string' ||
    typeof expiresOn !== 'string'
  )
    return { error: 'The invitation draft is invalid.' };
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
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      method: 'GET',
      cache: 'no-store',
      expectedStatus: 200,
    });
    if (!isUuid(me?.userId))
      return { error: 'The current staff actor could not be confirmed. No invitation was sent.' };
    actor = me.userId;
  } catch (error) {
    return describeFailure(error, 'admin:staff:create');
  }
  let invitation: StaffInvitation | null;
  try {
    const raw = await api<unknown>('/api/v1/admin/staff/invitations', {
      method: 'POST',
      expectedStatus: 200,
      body: {
        email: address,
        role,
        justification: trimmed,
        ...(expiry.expiresAt ? { expiresAt: expiry.expiresAt } : {}),
      },
      justification: trimmed,
    });
    invitation = exactInvitation(raw, actor, address, role, trimmed, expiry.expiresAt);
    if (!invitation) return unconfirmedInvite();
  } catch (error) {
    if (
      error instanceof ApiError &&
      ((error.status === 400 &&
        error.code === 'VALIDATION_FAILED' &&
        error.fieldErrors.length > 0) ||
        (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
        (error.status === 403 &&
          ['FORBIDDEN', 'MFA_REQUIRED', 'STEP_UP_REQUIRED'].includes(error.code)))
    )
      return describeFailure(error, 'admin:staff:create');
    return unconfirmedInvite();
  }
  return {
    invitation,
    success: `Invitation for ${humanise(invitation.role)} sent to ${invitation.emailHint}. The link works until ${timestamp(invitation.expiresAt)}; the role is granted only when its owner accepts with a verified matching email and the factor the role needs${['TRUST_SAFETY_ADMIN', 'ADMIN'].includes(invitation.role) ? ', followed by the required independent approval' : ''}.`,
  };
}

function unconfirmedInvite(): ActionResult {
  return {
    actionUnconfirmed: true,
    error:
      'The invitation could not be confirmed. Check the current invitations before sending another; the email may already have been sent.',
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

type AccessResult = ActionResult & {
  disabled?: StaffDisabled;
  enabled?: StaffEnabled;
  roles?: Role[];
};
const ACCESS_READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
function unconfirmedAccess(written: boolean): AccessResult {
  return {
    actionUnconfirmed: true,
    error: written
      ? 'The staff access change could not be confirmed. Read the current grants before another decision.'
      : 'The current staff grants could not be confirmed. No change was attempted. Read the current grants.',
  };
}
function accessFailure(error: unknown, written: boolean): AccessResult {
  if (
    error instanceof ApiError &&
    ((error.status === 400 && error.code === 'VALIDATION_FAILED' && error.fieldErrors.length > 0) ||
      (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
      (error.status === 403 &&
        ['FORBIDDEN', 'MFA_REQUIRED', 'STEP_UP_REQUIRED'].includes(error.code)))
  )
    return describeFailure(error, 'admin:staff:disable');
  return unconfirmedAccess(written);
}
export async function reloadStaffRoles(userId: string): Promise<AccessResult> {
  if (!isUuid(userId)) return { error: 'That is not a valid id.' };
  try {
    const roles = currentRoles(
      await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, ACCESS_READ),
      userId,
    );
    return roles ? { roles } : unconfirmedAccess(false);
  } catch (error) {
    return describeFailure(error, 'admin:user:read');
  }
}
export async function disableStaff(
  userId: string,
  displayed: Role[],
  justification: string,
): Promise<AccessResult> {
  if (!isUuid(userId) || typeof justification !== 'string')
    return { error: 'That is not a valid account or justification.' };
  const invalid = justified(justification);
  if (invalid) return invalid;
  const reviewed = displayedRoles(displayed);
  if (!reviewed || reviewed.length === 0)
    return { error: 'Review the account’s active staff roles first.' };
  try {
    const fresh = currentRoles(
      await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, ACCESS_READ),
      userId,
    );
    if (!fresh || !sameRoles(fresh, reviewed)) return unconfirmedAccess(false);
  } catch (error) {
    return accessFailure(error, false);
  }
  try {
    const disabled = disabledReceipt(
      await api<unknown>(`/api/v1/admin/staff/${encodeURIComponent(userId)}/disable`, {
        method: 'POST',
        expectedStatus: 200,
        justification: justification.trim(),
      }),
      userId,
    );
    if (!disabled) return unconfirmedAccess(true);
    return {
      disabled,
      success: `Staff access disabled: ${disabled.rolesRemoved.length} role(s) removed, ${disabled.sessionsRevoked} session(s) ended.`,
    };
  } catch (error) {
    return accessFailure(error, true);
  }
}
export async function enableStaff(
  userId: string,
  displayed: Role[],
  justification: string,
): Promise<AccessResult> {
  if (!isUuid(userId) || typeof justification !== 'string')
    return { error: 'That is not a valid account or justification.' };
  const invalid = justified(justification);
  if (invalid) return invalid;
  const reviewed = displayedRoles(displayed);
  if (reviewed?.length !== 0) return { error: 'Review the account’s current active roles first.' };
  try {
    const fresh = currentRoles(
      await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, ACCESS_READ),
      userId,
    );
    if (!fresh || !sameRoles(fresh, reviewed)) return unconfirmedAccess(false);
  } catch (error) {
    return accessFailure(error, false);
  }
  try {
    const enabled = enabledReceipt(
      await api<unknown>(`/api/v1/admin/staff/${encodeURIComponent(userId)}/enable`, {
        method: 'POST',
        expectedStatus: 200,
        justification: justification.trim(),
      }),
      userId,
    );
    if (!enabled) return unconfirmedAccess(true);
    return {
      enabled,
      success: `Staff access re-enabled: ${enabled.restored.length} role(s) restored, ${enabled.pendingApprovals.length} waiting for approval, ${enabled.skipped.length} not restored.`,
    };
  } catch (error) {
    // Server refuses when there is no open disablement; no other role action is implied.
    if (error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND')
      return {
        actionUnconfirmed: true,
        error:
          'No open staff disablement could be confirmed. Read the current grants before another decision.',
      };
    return accessFailure(error, true);
  }
}
