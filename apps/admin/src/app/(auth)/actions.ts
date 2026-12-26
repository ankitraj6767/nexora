'use server';

import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { formString, formStringRaw } from '@/lib/form';
import {
  setSession,
  clearSession,
  toSessionTokens,
  getAccessToken,
  getRefreshToken,
} from '@/lib/session';
import {
  staffMfaChallenge,
  setStaffMfa,
  readStaffMfa,
  clearStaffMfa,
  type StaffFactor,
} from '@/lib/staff-mfa';
import { checkedStaffAssertionOptions, type StaffAssertionOptions } from '@/lib/staff-webauthn';
import { staffPasskeysAvailable } from '@/lib/staff-passkey-capability';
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
  /** Only the pending challenge's non-secret factor metadata reaches the client. */
  mfaRequired?: true;
  methods?: readonly StaffFactor[];
  authenticated?: true;
  redirectTo?: string;
  restartRequired?: true;
}

const EXPIRED = 'That sign-in attempt expired. Start again.';
const UNCONFIRMED =
  'Sign-in could not be confirmed. Reload sign-in and check whether a session was opened.';
async function restartRequired(error: string): Promise<AuthFormState> {
  await clearStaffMfa();
  return { error, restartRequired: true };
}

/** Only a native authenticated envelope can write either staff session cookie. */
async function persistAuthenticated(
  response: LoginResponse | undefined,
  returnTo: string,
): Promise<AuthFormState> {
  if (
    response?.status !== 'AUTHENTICATED' ||
    response.mfa != null ||
    response.deviceVerification != null
  ) {
    return restartRequired(
      'Sign-in did not return a confirmed authenticated session. Start again.',
    );
  }
  const tokens = toSessionTokens(response.tokens);
  if (!tokens) return restartRequired('Sign-in did not return a usable session. Start again.');
  if (!(await clearStaffMfa()))
    return {
      error: 'The pending sign-in could not be cleared. Reload sign-in before continuing.',
      restartRequired: true,
    };
  try {
    if (
      !(await setSession(tokens)) ||
      (await getAccessToken()) !== tokens.accessToken ||
      (await getRefreshToken()) !== tokens.refreshToken
    ) {
      await clearSession();
      return {
        error: 'The staff session could not be stored. Check cookies and start again.',
        restartRequired: true,
      };
    }
  } catch {
    await clearSession();
    return {
      error: 'The staff session could not be stored. Check cookies and start again.',
      restartRequired: true,
    };
  }
  return { authenticated: true, redirectTo: safeReturnPath(returnTo) ?? '/' };
}

export async function signIn(_previous: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const identifier = formString(formData, 'identifier');
  // Password whitespace is significant.
  const password = formStringRaw(formData, 'password');
  if (!identifier || !password) return { error: 'Enter your email or username and your password.' };

  let response: LoginResponse;
  try {
    response = await api<LoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      body: { identifier, password },
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return { error: error.message };
    }
    return { error: UNCONFIRMED };
  }
  const destination = afterSignIn(formData);
  if (response?.status === 'MFA_REQUIRED') {
    const challenge = staffMfaChallenge(
      response.mfa?.mfaTicket,
      response.mfa?.methods,
      response.mfa?.expiresAt,
      destination,
    );
    if (
      !challenge ||
      response.tokens != null ||
      response.deviceVerification != null ||
      !(await setStaffMfa(challenge))
    ) {
      await clearStaffMfa();
      return { error: 'The second-factor step could not be started. Try signing in again.' };
    }
    return { mfaRequired: true, methods: challenge.methods };
  }
  if (response?.status === 'DEVICE_VERIFICATION_REQUIRED') {
    await clearStaffMfa();
    return {
      error: `This sign-in requires device verification. Verify your account through ${brand.name} before continuing to the staff console.`,
    };
  }
  const result = await persistAuthenticated(response, destination);
  if (result.authenticated && result.redirectTo) redirect(result.redirectTo);
  return result;
}

/** Completes TOTP/recovery using the same server-held challenge, no hidden ticket field. */
export async function completeMfa(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const pending = await readStaffMfa();
  if (!pending) return restartRequired(EXPIRED);
  if (!pending.methods.includes('totp') && !pending.methods.includes('recovery-code')) {
    return {
      error: 'Use the passkey registered for this account.',
      mfaRequired: true,
      methods: pending.methods,
    };
  }
  const code = formString(formData, 'code');
  if (!code)
    return {
      error: 'Enter the code from your authenticator or a recovery code.',
      mfaRequired: true,
      methods: pending.methods,
    };
  try {
    const response = await api<LoginResponse>('/api/v1/auth/mfa', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      body: { mfaTicket: pending.ticket, code },
    });
    return await persistAuthenticated(response, pending.returnTo);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SESSION_REVOKED')
      return restartRequired(EXPIRED);
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return { error: error.message, mfaRequired: true, methods: pending.methods };
    }
    return restartRequired(UNCONFIRMED);
  }
}

/** Pending password MFA passkey, not an independent or passwordless staff login. */
export async function beginStaffPasskeySignIn(): Promise<
  | { ok: true; options: StaffAssertionOptions }
  | { ok: false; error: string; restartRequired?: true }
> {
  const pending = await readStaffMfa();
  if (!pending) {
    await clearStaffMfa();
    return { ok: false, error: EXPIRED, restartRequired: true };
  }
  if (!pending.methods.includes('webauthn') || !(await staffPasskeysAvailable())) {
    return {
      ok: false,
      error:
        'Passkeys are not available for this sign-in. Use an enrolled factor or ask your administrator.',
    };
  }
  try {
    const value = await api<unknown>('/api/v1/auth/webauthn/assertion/options', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      body: { mfaTicket: pending.ticket },
    });
    const options = checkedStaffAssertionOptions(value);
    if (!options)
      return {
        ok: false,
        error: 'The console did not receive usable passkey options. No session was opened.',
      };
    return { ok: true, options };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SESSION_REVOKED') {
      await clearStaffMfa();
      return { ok: false, error: EXPIRED, restartRequired: true };
    }
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    )
      return { ok: false, error: error.message };
    return {
      ok: false,
      error: 'The passkey request could not be started. Try again when you are ready.',
    };
  }
}

export async function finishStaffPasskeySignIn(assertion: string): Promise<AuthFormState> {
  const pending = await readStaffMfa();
  if (!pending) return restartRequired(EXPIRED);
  if (!pending.methods.includes('webauthn'))
    return { error: 'No passkey is registered for this sign-in.' };
  if (typeof assertion !== 'string' || !assertion.trim() || assertion.length > 20_000) {
    return { error: 'The passkey did not return a usable response. Try again.' };
  }
  try {
    const response = await api<LoginResponse>('/api/v1/auth/webauthn/assertion', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      body: { mfaTicket: pending.ticket, response: assertion },
    });
    return await persistAuthenticated(response, pending.returnTo);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SESSION_REVOKED')
      return restartRequired(EXPIRED);
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return { error: error.message, mfaRequired: true, methods: pending.methods };
    }
    return restartRequired(UNCONFIRMED);
  }
}

export async function cancelStaffMfa(returnTo?: string): Promise<AuthFormState> {
  const pending = await readStaffMfa();
  if (!(await clearStaffMfa()))
    return { error: 'The pending sign-in could not be cleared. Reload sign-in.' };
  const next = pending?.returnTo ?? safeReturnPath(returnTo);
  return {
    redirectTo: next && next !== '/' ? `/login?next=${encodeURIComponent(next)}` : '/login',
  };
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
  await clearStaffMfa();
  redirect('/login');
}
