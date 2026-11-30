'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { checkedGrant, checkedRevocation } from '@/lib/role-receipt';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { GRANT_MAX_DAYS, JUSTIFICATION_MIN } from '@/lib/limits';
import type { AccountState, ContactDetails, Role } from '@/lib/types';

/**
 * The account screen's writes.
 *
 * Plain async functions called from client components rather than `useActionState` form actions, because
 * every one of them sits behind a confirmation dialogue and some behind a step-up prompt — both of which
 * need to re-run the *same* call with the *same* arguments, which a form submission cannot express.
 *
 * <h2>Every argument is re-validated here</h2>
 * A Server Action is a public endpoint: whatever the component would never send, a crafted POST can. So
 * the checks below do not trust that the component already checked, and every id is encoded into the
 * path rather than concatenated.
 *
 * <h2>The justification is the same string in two places, and that is intentional</h2>
 * Where a route requires `X-Nexora-Justification`, the same text goes in the body's `reason` /
 * `justification`, which is what the audit row records and what an appeal is answered against. Sending
 * different values would leave the access log and the audit trail telling different stories.
 */

/** Kept for existing imports; the shape is the console-wide one. */
export type AccountActionState = ActionResult;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Mirrors `AdminUserService.ADMINISTRABLE_STATES`. Anything else is refused before the request. */
const SETTABLE_STATES: readonly AccountState[] = ['ACTIVE', 'SUSPENDED', 'BANNED', 'DEACTIVATED'];

/**
 * Roles the server refuses to grant from any route, whatever the caller holds.
 *
 * `SUPER_ADMIN` is break-glass: it exists only inside an activated, time-boxed session and is never a
 * standing grant. `USER` is implicit and `SERVICE_ACCOUNT` is not a person. Refused here as well so a
 * crafted request is not even sent — the server remains the control.
 */
const NEVER_GRANTED: readonly Role[] = ['USER', 'SERVICE_ACCOUNT', 'SUPER_ADMIN'];

function tooShort(text: string): ActionResult | null {
  if (text.trim().length < JUSTIFICATION_MIN) {
    return {
      error: `Write at least ${JUSTIFICATION_MIN} characters explaining why. This is recorded against your account.`,
    };
  }
  return null;
}

function badId(...ids: string[]): ActionResult | null {
  return ids.every((id) => UUID.test(id)) ? null : { error: 'That is not a valid id.' };
}

/**
 * Moves an account to a new state.
 *
 * Step-up protected on the server (15 minutes). A `STEP_UP_REQUIRED` comes back as `needsStepUp` and the
 * component retries this exact call once the reviewer re-enters a code.
 */
export async function changeAccountState(
  userId: string,
  state: AccountState,
  reason: string,
): Promise<ActionResult> {
  const invalid = badId(userId) ?? tooShort(reason);
  if (invalid) {
    return invalid;
  }
  if (!SETTABLE_STATES.includes(state)) {
    return { error: 'That state cannot be set from the console.' };
  }
  const trimmed = reason.trim();
  try {
    const confirmed = await api<{ userId: string; state: AccountState } | null>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/state`,
      { method: 'POST', body: { state, reason: trimmed }, justification: trimmed },
    );
    if (confirmed?.userId !== userId || confirmed.state !== state) {
      return {
        error:
          'The updated account state could not be confirmed. Reload this account before taking another action.',
      };
    }
  } catch (error) {
    return describeFailure(error, 'admin:user:state:write');
  }
  revalidatePath(`/users/${userId}`);
  return {
    confirmedAccountState: { userId, state },
    success:
      state === 'BANNED' || state === 'SUSPENDED'
        ? `Account moved to ${state}. Every session was ended.`
        : `Account moved to ${state}.`,
  };
}

/** Ends every session on the account. The account-takeover response; deliberately not step-up gated. */
export async function endAllSessions(userId: string, reason: string): Promise<ActionResult> {
  const invalid = badId(userId) ?? tooShort(reason);
  if (invalid) {
    return invalid;
  }
  let result: { sessionsEnded?: number } | undefined;
  try {
    result = await api<{ sessionsEnded?: number }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/sessions`,
      { method: 'DELETE', justification: reason.trim() },
    );
  } catch (error) {
    return describeFailure(error, 'security:session:revoke:any');
  }
  revalidatePath(`/users/${userId}`);
  const ended = result?.sessionsEnded ?? 0;
  return {
    // Zero is worth saying rather than hiding. "There were none" and "it did not work" look identical
    // otherwise, and during a takeover report that difference matters.
    success:
      ended === 0
        ? 'There were no live sessions to end.'
        : `${ended} session(s) ended. The account has to sign in again.`,
  };
}

/**
 * Ends one session.
 *
 * No justification header: the route does not require one, and the `reason` it takes is a revocation
 * *code* recorded on the session row (`ADMIN_REVOKE`), not prose. The audit row is still written.
 */
export async function endSession(userId: string, sessionId: string): Promise<ActionResult> {
  const invalid = badId(userId, sessionId);
  if (invalid) {
    return invalid;
  }
  try {
    await api<unknown>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}?reason=ADMIN_REVOKE`,
      { method: 'DELETE' },
    );
  } catch (error) {
    return describeFailure(error, 'security:session:revoke:any');
  }
  revalidatePath(`/users/${userId}`);
  return { success: 'Session ended. That device has to sign in again.' };
}

/**
 * Grants a role.
 *
 * <h2>What the server enforces that this cannot</h2>
 * The grant ceiling (nobody grants a role at or above their own rank), the self-grant refusal, and the
 * 365-day cap. The first two depend on the caller's roles, which the console does not hold locally and
 * should not guess at — a refusal is shown as the server worded it.
 *
 * Step-up protected and justification-required.
 *
 * @param expiresOn `YYYY-MM-DD`, or empty for a permanent grant. Interpreted as the end of that day in
 *   UTC, so "until the 30th" does not lapse at midnight on the 29th for a reviewer east of Greenwich.
 */
export async function grantRole(
  userId: string,
  role: Role,
  expiresOn: string,
  justification: string,
): Promise<ActionResult> {
  const invalid = badId(userId) ?? tooShort(justification);
  if (invalid) {
    return invalid;
  }
  if (NEVER_GRANTED.includes(role)) {
    return { error: `${role} is never granted from the console.` };
  }
  let expiresAt: string | undefined;
  if (expiresOn) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) {
      return { error: 'Choose an expiry date, or leave it empty for no expiry.' };
    }
    const end = new Date(`${expiresOn}T23:59:59Z`);
    const now = Date.now();
    if (Number.isNaN(end.getTime()) || end.getTime() <= now) {
      return { error: 'The expiry has to be in the future.' };
    }
    if (end.getTime() - now > GRANT_MAX_DAYS * 86_400_000) {
      return { error: `A grant can last at most ${GRANT_MAX_DAYS} days.` };
    }
    expiresAt = end.toISOString();
  }
  const trimmed = justification.trim();
  let grant;
  try {
    const response = await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}/roles`, {
      method: 'POST',
      body: { role, justification: trimmed, ...(expiresAt ? { expiresAt } : {}) },
      justification: trimmed,
    });
    grant = checkedGrant(response, role, trimmed, expiresAt);
  } catch (error) {
    return roleWriteFailure(error, 'admin:role:grant');
  }
  if (!grant) return unconfirmedRoleWrite();
  revalidatePath(`/users/${userId}`);
  return {
    confirmedRoleChange: { userId, role, grant },
    success: expiresAt
      ? `Granted ${role} until ${expiresOn}. It applies on the account's next request.`
      : `Granted ${role} with no expiry. It applies on the account's next request, and it will be flagged in the access review.`,
  };
}

/**
 * Revokes a role.
 *
 * Not step-up protected on the server — removing access is the safe direction — but justification is
 * required and the grant ceiling still applies.
 */
export async function revokeRole(
  userId: string,
  role: Role,
  reason: string,
): Promise<ActionResult> {
  const invalid = badId(userId) ?? tooShort(reason);
  if (invalid) {
    return invalid;
  }
  const trimmed = reason.trim();
  try {
    const response = await api<unknown>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/roles/${encodeURIComponent(role)}?reason=${encodeURIComponent(trimmed)}`,
      { method: 'DELETE', justification: trimmed },
    );
    if (!checkedRevocation(response, role)) return unconfirmedRoleWrite();
  } catch (error) {
    return roleWriteFailure(error, 'admin:role:revoke');
  }
  revalidatePath(`/users/${userId}`);
  return {
    confirmedRoleChange: { userId, role, grant: null },
    success: `Revoked ${role}. It stops applying on the account's next request.`,
  };
}

function unconfirmedRoleWrite(): ActionResult {
  return {
    error:
      'The role change could not be confirmed. Reload this account before taking another role action.',
    roleChangeUnconfirmed: true,
  };
}

function roleWriteFailure(error: unknown, permission: string): ActionResult {
  if (!(error instanceof ApiError) || error.status >= 500) return unconfirmedRoleWrite();
  return describeFailure(error, permission);
}

/**
 * Reads the account's contact details.
 *
 * <h2>Returned to the one component that asked, and nowhere else</h2>
 * Not cached (the seam is `no-store`), not revalidated into the page, not put in a URL, and not logged.
 * The address lives in client state until the reviewer navigates away. The server writes an audit row
 * naming the field and carrying the justification, which is why the justification is required text
 * rather than a checkbox.
 */
export async function revealContact(
  userId: string,
  justification: string,
): Promise<ActionResult & { contact?: ContactDetails }> {
  const invalid = badId(userId) ?? tooShort(justification);
  if (invalid) {
    return invalid;
  }
  try {
    const contact = await api<ContactDetails>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/contact`,
      { justification: justification.trim() },
    );
    return {
      contact,
      success: 'Contact details read. This access is recorded in the audit trail.',
    };
  } catch (error) {
    return describeFailure(error, 'admin:user:contact:read:case');
  }
}
