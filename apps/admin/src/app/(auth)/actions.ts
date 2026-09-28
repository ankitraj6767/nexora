'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { formString, formStringRaw } from '@/lib/form';
import { setSession, clearSession, toSessionTokens } from '@/lib/session';
import type { LoginResponse } from '@/lib/types';
import { safeReturnPath } from '@/lib/validate';

/**
 * Where a completed sign-in goes: the form's `next` when it is a same-origin path, otherwise the overview.
 * Re-checked here because a Server Action accepts whatever is posted to it.
 */
function afterSignIn(formData: FormData): string {
  return safeReturnPath(formString(formData, 'next')) ?? '/';
}

/**
 * Staff sign-in.
 *
 * <h2>Two steps, always, for staff</h2>
 * The password step returns either `AUTHENTICATED` or `MFA_REQUIRED`. For a staff account it will
 * essentially always be the latter, because `AuthorizationInterceptor.checkStaffMfa` refuses a staff
 * principal whose session carries no second factor — so a password-only session would sign in and then
 * be refused on every screen. The form therefore treats `AUTHENTICATED` as a valid but unusual outcome
 * rather than the happy path.
 *
 * <h2>What this deliberately does not do</h2>
 * It does not check roles. A moderator with no staff role signs in successfully and the console then
 * tells them they have no access — which is the honest sequence, because authentication and
 * authorization are different questions and only the API can answer the second one. Deciding here from
 * a token would mean parsing claims the token does not carry: roles are loaded per request from
 * `identity_user_role` and never put in the JWT.
 */

export interface AuthFormState {
  error?: string;
  /** Present when the password step succeeded and a second factor is required. */
  mfaTicket?: string;
  /**
   * Which factors the account can actually produce, in the server's preference order.
   *
   * `readonly`, because `@nexora/contracts` is generated with `--immutable` and the array arrives from
   * there. Widening it to a mutable `string[]` would mean copying on every hand-off for no reason.
   */
  methods?: readonly string[];
  /**
   * Set when the account holds a role requiring a hardware factor and the session cannot satisfy it.
   * The form uses this to point at passkey enrolment instead of showing a generic permission error.
   */
  needsPasskey?: boolean;
}

export async function signIn(_previous: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const identifier = formString(formData, 'identifier');
  // formStringRaw, not formString: leading or trailing whitespace can be part of a password, and
  // trimming it here would silently reject a correct one with "that password is incorrect".
  const password = formStringRaw(formData, 'password');

  if (!identifier || !password) {
    return { error: 'Enter your email or username and your password.' };
  }

  let response: LoginResponse;
  try {
    response = await api<LoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      anonymous: true,
      body: { identifier, password },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      // The server's message is shown directly. It is written for exactly this purpose and is uniform
      // for unknown accounts and wrong passwords, so it cannot be used to enumerate.
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  if (response.status === 'MFA_REQUIRED') {
    const ticket = response.mfa?.mfaTicket;
    if (!ticket) {
      // The server said a factor is required and did not say how to provide one. Surfaced rather than
      // silently retried, because retrying the password step would just produce the same thing.
      return { error: 'The second-factor step could not be started. Try signing in again.' };
    }
    return { mfaTicket: ticket, methods: response.mfa?.methods ?? [] };
  }

  const tokens = toSessionTokens(response.tokens);
  if (!tokens) {
    return { error: 'Sign-in did not return a usable session. Try again.' };
  }
  if (!(await setSession(tokens))) {
    return { error: 'The session could not be stored. Check that cookies are enabled.' };
  }

  redirect(afterSignIn(formData));
}

/** Completes the TOTP or recovery-code step. */
export async function completeMfa(
  previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const ticket = formString(formData, 'mfaTicket');
  // Trimmed deliberately: authenticator apps and password managers routinely paste a code with a
  // trailing space, and refusing that reads to the user as "the code is wrong".
  const code = formString(formData, 'code');

  if (!ticket) {
    return { error: 'That sign-in attempt expired. Start again.' };
  }
  if (!code) {
    return { ...previous, mfaTicket: ticket, error: 'Enter the code from your authenticator.' };
  }

  let response: LoginResponse;
  try {
    response = await api<LoginResponse>('/api/v1/auth/mfa', {
      method: 'POST',
      anonymous: true,
      body: { mfaTicket: ticket, code },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      // A bad code leaves the ticket usable until its attempt cap is reached, so the ticket is carried
      // forward — dropping it would force a fresh password entry after one typo.
      return { ...previous, mfaTicket: ticket, error: error.message };
    }
    return { ...previous, mfaTicket: ticket, error: 'We could not reach the API. Try again.' };
  }

  const tokens = toSessionTokens(response.tokens);
  if (!tokens) {
    return { error: 'Sign-in did not return a usable session. Try again.' };
  }
  if (!(await setSession(tokens))) {
    return { error: 'The session could not be stored. Check that cookies are enabled.' };
  }

  redirect(afterSignIn(formData));
}

/**
 * Signs out.
 *
 * Revoke first, then clear. The other order discards the token needed to authenticate the revocation,
 * leaving a live staff session on the server that the person believes they ended.
 */
export async function signOut(): Promise<void> {
  try {
    await api<void>('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Already expired, revoked, or the API is unreachable. The local cookies still have to go — a
    // failed revocation must not leave somebody stuck signed in to a console they are trying to leave.
  }
  await clearSession();
  redirect('/login');
}
