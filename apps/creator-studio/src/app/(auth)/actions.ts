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
  creatorMfaChallenge,
  setCreatorMfa,
  readCreatorMfa,
  clearCreatorMfa,
  type CreatorFactor,
} from '@/lib/creator-mfa';
import {
  checkedCreatorAssertionOptions,
  type CreatorAssertionOptions,
} from '@/lib/creator-webauthn';
import { creatorPasskeysAvailable } from '@/lib/creator-passkey-capability';
import type { LoginResponse } from '@/lib/types';

/** Creator sign-in preserves ordinary password-only sessions, and the account's
 * enrolled MFA choices. Authorization remains with the API; no Creator role is inferred here. */
export interface AuthFormState {
  error?: string;
  /** Only the pending challenge's non-secret factor metadata reaches the client. */
  mfaRequired?: true;
  methods?: readonly CreatorFactor[];
  authenticated?: true;
  redirectTo?: string;
  restartRequired?: true;
}

const EXPIRED = 'That sign-in attempt expired. Start again.';
const UNCONFIRMED =
  'Sign-in could not be confirmed. Reload sign-in and check whether a session was opened.';
async function restartRequired(error: string): Promise<AuthFormState> {
  await clearCreatorMfa();
  return { error, restartRequired: true };
}

/** Only a native authenticated envelope can write either Studio session cookie. */
async function persistAuthenticated(response: LoginResponse | undefined): Promise<AuthFormState> {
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
  if (!(await clearCreatorMfa()))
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
        error: 'The Studio session could not be stored. Check cookies and start again.',
        restartRequired: true,
      };
    }
  } catch {
    await clearSession();
    return {
      error: 'The Studio session could not be stored. Check cookies and start again.',
      restartRequired: true,
    };
  }
  return { authenticated: true, redirectTo: '/' };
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
  if (response?.status === 'MFA_REQUIRED') {
    const challenge = creatorMfaChallenge(
      response.mfa?.mfaTicket,
      response.mfa?.methods,
      response.mfa?.expiresAt,
    );
    if (
      !challenge ||
      response.tokens != null ||
      response.deviceVerification != null ||
      !(await setCreatorMfa(challenge))
    ) {
      await clearCreatorMfa();
      return { error: 'The second-factor step could not be started. Try signing in again.' };
    }
    return { mfaRequired: true, methods: challenge.methods };
  }
  if (response?.status === 'DEVICE_VERIFICATION_REQUIRED') {
    await clearCreatorMfa();
    return {
      error: `This sign-in requires device verification. Verify your account through ${brand.name} before continuing to the Studio.`,
    };
  }
  const result = await persistAuthenticated(response);
  if (result.authenticated && result.redirectTo) redirect(result.redirectTo);
  return result;
}

/** Completes TOTP/recovery using the same server-held challenge, no hidden ticket field. */
export async function completeMfa(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const pending = await readCreatorMfa();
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
    return await persistAuthenticated(response);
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

/** Pending password MFA passkey, not an independent or passwordless creator login. */
export async function beginCreatorPasskeySignIn(): Promise<
  | { ok: true; options: CreatorAssertionOptions }
  | { ok: false; error: string; restartRequired?: true }
> {
  const pending = await readCreatorMfa();
  if (!pending) {
    await clearCreatorMfa();
    return { ok: false, error: EXPIRED, restartRequired: true };
  }
  if (!pending.methods.includes('webauthn') || !(await creatorPasskeysAvailable())) {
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
    const options = checkedCreatorAssertionOptions(value);
    if (!options)
      return {
        ok: false,
        error: 'The console did not receive usable passkey options. No session was opened.',
      };
    return { ok: true, options };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SESSION_REVOKED') {
      await clearCreatorMfa();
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

export async function finishCreatorPasskeySignIn(assertion: string): Promise<AuthFormState> {
  const pending = await readCreatorMfa();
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
    return await persistAuthenticated(response);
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

export async function cancelCreatorMfa(): Promise<AuthFormState> {
  if (!(await clearCreatorMfa()))
    return { error: 'The pending sign-in could not be cleared. Reload sign-in.' };
  return { redirectTo: '/login' };
}

/**
 * Signs out.
 *
 * Revoke first, then clear. The other order discards the token needed to authenticate the revocation,
 * leaving a live Studio session on the server that the person believes they ended.
 */
export async function signOut(): Promise<void> {
  try {
    await api<void>('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Already expired, revoked, or the API is unreachable. The local cookies still have to go — a
    // failed revocation must not leave somebody stuck signed in to a console they are trying to leave.
  }
  await clearSession();
  await clearCreatorMfa();
  redirect('/login');
}
