'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { humanise } from '@/lib/format';
import { INVITATION_COOKIE, INVITATION_PATH } from '@/lib/invitation';
import { INVITATION_TOKEN_MAX } from '@/lib/limits';
import { clearSession } from '@/lib/session';
import type { StaffInvitationAccepted } from '@/lib/types';
import { checkedAcceptance } from './accept-receipt';

export interface AcceptState extends ActionResult {
  accepted?: StaffInvitationAccepted;
  /** The server answered `MFA_REQUIRED`: this session does not carry the factor the role needs. */
  needsFactor?: boolean;
  /** No token to present, or the server said the link is not open for this account. */
  unusable?: boolean;
}

const SIGN_IN = `/login?next=${encodeURIComponent(INVITATION_PATH)}`;

/**
 * Accepts the invitation whose token `middleware.ts` put in the `nxs_invite` cookie.
 *
 * The token is read here, on the server, and nowhere else: the form posts nothing but the click. It is
 * never returned to the client, never logged, and the cookie is cleared once the invitation is used.
 *
 * <h2>What each refusal means</h2>
 * - `404` is one answer for an unknown, revoked, accepted or lapsed link *and* for a link sent to a
 *   different address than this account's verified primary email — the server does not say which, so
 *   neither can this. The cookie is kept, so the invitee can sign in to the right account and try again.
 * - `403 MFA_REQUIRED` means the session was not signed in with the factor the role needs. Enrolling the
 *   factor is not enough; the session has to have used it.
 * - Anything else is the server's own sentence (the inviter was demoted, the role's expiry has passed).
 */
export async function acceptInvitation(
  _previous: AcceptState,
  _formData: FormData,
): Promise<AcceptState> {
  const jar = await cookies();
  const token = jar.get(INVITATION_COOKIE)?.value ?? '';
  if (token === '' || token.length > INVITATION_TOKEN_MAX) {
    return {
      unusable: true,
      error:
        'There is no invitation link to accept in this browser. Open the link from your invitation email again.',
    };
  }

  let accepted: StaffInvitationAccepted | null;
  try {
    accepted = checkedAcceptance(
      await api<unknown>('/api/v1/staff/invitations/accept', {
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        body: { token },
      }),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated && ['UNAUTHENTICATED', 'SESSION_REVOKED'].includes(error.code)) {
        redirect(SIGN_IN);
      }
      const reference =
        error.requestId && !error.requestId.includes(token) ? ` (request ${error.requestId})` : '';
      if (error.status === 404 && error.code === 'NOT_FOUND') {
        return {
          unusable: true,
          code: error.code,
          error: `This invitation can't be accepted by this account. The link may have expired, been revoked or already been used — or it was sent to an address other than this account's verified primary email.${reference}`,
        };
      }
      if (error.needsStrongerFactor) {
        return {
          needsFactor: true,
          code: error.code,
          error: error.message.includes(token)
            ? 'This session does not carry the required factor.'
            : `${error.message}${reference}`,
        };
      }
    }
    if (
      error instanceof ApiError &&
      [400, 403, 409, 422, 429].includes(error.status) &&
      error.code !== 'UNKNOWN'
    ) {
      const failure = describeFailure(error, undefined);
      return JSON.stringify(failure).includes(token) ? unconfirmedAcceptance() : failure;
    }
    return unconfirmedAcceptance();
  }

  if (!accepted) return unconfirmedAcceptance();
  // The invitation is consumed only after an authoritative native receipt. If local cookie deletion
  // fails, the confirmed backend acceptance remains true; no second acceptance is sent.
  try {
    jar.delete({ name: INVITATION_COOKIE, path: INVITATION_PATH });
  } catch {
    /* The server has already consumed the token. */
  }
  return {
    accepted,
    success:
      accepted.outcome === 'GRANTED'
        ? `Accepted. Your account now holds ${humanise(accepted.role)}.`
        : `Accepted. Granting ${humanise(accepted.role)} needs a second administrator's approval; you will hold it once they approve.`,
  };
}

function unconfirmedAcceptance(): AcceptState {
  return {
    actionUnconfirmed: true,
    error:
      'The invitation acceptance could not be confirmed. Check your current access or ask the inviter to review the invitation before trying again.',
  };
}

/**
 * Signs out and returns to sign-in with the invitation still waiting, for an invitee signed in to the
 * wrong account or without the factor the role needs. Revoke first, then clear — as `signOut` does.
 */
export async function switchAccount(): Promise<void> {
  try {
    await api<void>('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Already expired, revoked, or unreachable. The local cookies still have to go.
  }
  await clearSession();
  redirect(SIGN_IN);
}
