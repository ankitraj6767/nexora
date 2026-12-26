'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { checkedGrant, checkedRevocation } from '@/lib/role-receipt';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { GRANT_MAX_DAYS, JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { AccountState, AdminSession, ContactDetails, Role } from '@/lib/types';
import { endedCount, liveSessions } from './session-receipt';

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

/** Only the server's authorized account detail and exact state write receipt are authoritative. */
const ACCOUNT_STATES: readonly AccountState[] = [
  'PENDING_VERIFICATION',
  'ACTIVE',
  'SUSPENDED',
  'BANNED',
  'DEACTIVATED',
  'DELETION_PENDING',
  'DELETED',
];
type StateResult = ActionResult & {
  accountStateUnconfirmed?: true;
  currentAccountState?: { userId: string; state: AccountState };
  currentSessions?: AdminSession[] | null;
};
function accountStateView(
  raw: unknown,
  userId: string,
): { userId: string; state: AccountState } | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { userId?: string; state?: AccountState };
  return value.userId === userId && value.state && ACCOUNT_STATES.includes(value.state)
    ? { userId, state: value.state }
    : null;
}
function uncertainState(written: boolean): StateResult {
  return {
    accountStateUnconfirmed: true,
    error: written
      ? 'The account state change could not be confirmed. Read the current account before another decision.'
      : 'The current account state could not be confirmed. No change was attempted. Read the account first.',
  };
}
function stateFailure(error: unknown, written: boolean): StateResult {
  if (
    error instanceof ApiError &&
    ((error.status === 400 && error.code === 'VALIDATION_FAILED' && error.fieldErrors.length > 0) ||
      (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
      (error.status === 403 &&
        ['FORBIDDEN', 'MFA_REQUIRED', 'STEP_UP_REQUIRED'].includes(error.code)) ||
      (error.status === 409 && error.code === 'APPROVAL_REQUIRED') ||
      (error.status === 422 && error.code === 'UNPROCESSABLE'))
  )
    return describeFailure(error, 'admin:user:state:write');
  return uncertainState(written);
}
export async function reloadAccountState(userId: string): Promise<StateResult> {
  const invalid = badId(userId);
  if (invalid) return invalid;
  try {
    const raw = await api<{ account?: unknown }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}`,
      { method: 'GET', cache: 'no-store', expectedStatus: 200 },
    );
    const current = accountStateView(raw?.account, userId);
    return current
      ? { currentAccountState: current, currentSessions: liveSessions(raw, userId) }
      : uncertainState(false);
  } catch (error) {
    return describeFailure(error, 'admin:user:read');
  }
}
export async function changeAccountState(
  userId: string,
  previous: AccountState,
  state: AccountState,
  reason: string,
): Promise<StateResult> {
  if (typeof reason !== 'string') return { error: 'Write a valid reason.' };
  const invalid = badId(userId) ?? tooShort(reason);
  if (invalid) return invalid;
  if (reason.trim().length > REASON_MAX)
    return { error: `Write at most ${REASON_MAX} characters.` };
  if (
    !ACCOUNT_STATES.includes(previous) ||
    previous === 'DELETED' ||
    previous === state ||
    !SETTABLE_STATES.includes(state)
  )
    return { error: 'That state cannot be set from the console.' };
  const path = `/api/v1/admin/users/${encodeURIComponent(userId)}`;
  try {
    const raw = await api<{ account?: unknown }>(path, {
      method: 'GET',
      cache: 'no-store',
      expectedStatus: 200,
    });
    const current = accountStateView(raw?.account, userId);
    if (current?.state !== previous) return uncertainState(false);
  } catch (error) {
    return stateFailure(error, false);
  }
  const trimmed = reason.trim();
  try {
    const receipt = accountStateView(
      await api<unknown>(`${path}/state`, {
        method: 'POST',
        expectedStatus: 200,
        body: { state, reason: trimmed },
        justification: trimmed,
      }),
      userId,
    );
    if (receipt?.state !== state) return uncertainState(true);
    // The response confirms state, not a session count. The independent current account read can
    // show sessions that remained or authenticated again without attributing them to this mutation.
    return { confirmedAccountState: receipt, success: `Account moved to ${state}.` };
  } catch (error) {
    return stateFailure(error, true);
  }
}

/** Exact owner-scoped session receipts. The emergency revocation paths retain their existing authorization. */
export type SessionActionResult = ActionResult & {
  sessionsEnded?: number;
  sessions?: AdminSession[];
  check?: true;
};
const SESSION_PERMISSION = 'security:session:revoke:any';
function unconfirmedSession(): SessionActionResult {
  return {
    check: true,
    error:
      'The session change could not be confirmed. Read the current sessions before another decision.',
  };
}
function sessionFailure(error: unknown): SessionActionResult {
  if (
    error instanceof ApiError &&
    ((error.status === 400 && error.code === 'VALIDATION_FAILED' && error.fieldErrors.length > 0) ||
      (error.status === 401 && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) ||
      (error.status === 403 && ['FORBIDDEN', 'MFA_REQUIRED'].includes(error.code)))
  )
    return describeFailure(error, SESSION_PERMISSION);
  return unconfirmedSession();
}
export async function reloadSessions(userId: string): Promise<SessionActionResult> {
  const invalid = badId(userId);
  if (invalid) return invalid;
  try {
    const sessions = liveSessions(
      await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'GET',
        cache: 'no-store',
        expectedStatus: 200,
      }),
      userId,
    );
    return sessions ? { sessions } : { error: 'The current sessions could not be confirmed.' };
  } catch (error) {
    return describeFailure(error, 'admin:user:read');
  }
}
export async function endAllSessions(userId: string, reason: string): Promise<SessionActionResult> {
  if (typeof reason !== 'string') return { error: 'Write a valid justification.' };
  const invalid = badId(userId) ?? tooShort(reason);
  if (invalid) return invalid;
  if (reason.trim().length > REASON_MAX)
    return { error: `Write at most ${REASON_MAX} characters.` };
  try {
    const ended = endedCount(
      await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}/sessions`, {
        method: 'DELETE',
        expectedStatus: 200,
        justification: reason.trim(),
      }),
    );
    if (ended === null) return unconfirmedSession();
    return {
      sessionsEnded: ended,
      success:
        ended === 0
          ? 'There were no live sessions to end.'
          : `${ended} session(s) ended. Those devices have to sign in again.`,
    };
  } catch (error) {
    return sessionFailure(error);
  }
}
/** No justification or step-up required by the existing single-session endpoint. */
export async function endSession(userId: string, sessionId: string): Promise<SessionActionResult> {
  const invalid = badId(userId, sessionId);
  if (invalid) return invalid;
  try {
    const ended = endedCount(
      await api<unknown>(
        `/api/v1/admin/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}?reason=ADMIN_REVOKE`,
        { method: 'DELETE', expectedStatus: 200 },
      ),
    );
    if (ended !== 1) return unconfirmedSession();
    return { sessionsEnded: 1, success: 'Session ended. That device has to sign in again.' };
  } catch (error) {
    return sessionFailure(error);
  }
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
  if (typeof justification !== 'string') return { error: 'Write a valid justification.' };
  const invalid = badId(userId) ?? tooShort(justification);
  if (invalid) return invalid;
  const reason = justification.trim();
  if (reason.length > REASON_MAX) return { error: `Write at most ${REASON_MAX} characters.` };
  const unconfirmed: ActionResult = {
    error:
      'Contact read could not be confirmed. Details are withheld. Review the audit trail before a new read.',
    actionUnconfirmed: true,
  };
  try {
    const raw = await api<unknown>(`/api/v1/admin/users/${encodeURIComponent(userId)}/contact`, {
      method: 'GET',
      cache: 'no-store',
      expectedStatus: 200,
      noRetry: true,
      justification: reason,
    });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return unconfirmed;
    const value = raw as Record<string, unknown>;
    if (
      value.userId !== userId.toLowerCase() ||
      Object.keys(value).some((key) => key !== 'userId' && key !== 'email') ||
      (value.email !== undefined &&
        value.email !== null &&
        (typeof value.email !== 'string' || !value.email.trim() || value.email.length > 320))
    )
      return unconfirmed;
    // Nothing other than the exact authorized account and its one documented field crosses the client boundary.
    const contact: ContactDetails = {
      userId: userId.toLowerCase(),
      ...(typeof value.email === 'string' ? { email: value.email } : {}),
    };
    return {
      contact,
      success: 'Contact details read. This access is recorded in the audit trail.',
    };
  } catch (error) {
    if (error instanceof ApiError && [400, 401, 403, 404, 429].includes(error.status)) {
      return describeFailure(error, 'admin:user:contact:read:case');
    }
    return unconfirmed;
  }
}
