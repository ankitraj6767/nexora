'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { formString, formStringRaw } from '@/lib/form';
import { setSession, clearSession, toSessionTokens } from '@/lib/session';
import type { LoginResponse } from '@/lib/types';

/**
 * Creator sign-in.
 *
 * <h2>Two steps, because some accounts have a second factor and some do not</h2>
 * The password step returns either `AUTHENTICATED` or `MFA_REQUIRED`. Unlike the staff console, a
 * creator account is not forced to carry a second factor, so `AUTHENTICATED` is the ordinary happy
 * path here and `MFA_REQUIRED` is the branch for accounts that have enrolled one. Both are handled.
 *
 * <h2>What this does not do</h2>
 * It does not check that the account holds a `CREATOR` or `BUSINESS` role. Authentication and
 * authorization are different questions: a plain user signs in successfully and the studio then tells
 * them which surfaces need a creator role, which is the honest sequence. Roles are loaded per request
 * from `identity_user_role` and are never in the JWT, so deciding here would mean parsing claims that
 * do not exist.
 */

export interface AuthFormState {
  error?: string;
  mfaTicket?: string;
  methods?: readonly string[];
}

export async function signIn(_previous: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const identifier = formString(formData, 'identifier');
  // Raw, not trimmed: leading or trailing whitespace can be part of a password, and trimming would
  // silently reject a correct one as incorrect.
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
      // The server's message is uniform for unknown accounts and wrong passwords, so it cannot be
      // used to enumerate. Shown directly.
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }

  if (response.status === 'MFA_REQUIRED') {
    const ticket = response.mfa?.mfaTicket;
    if (!ticket) {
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

  redirect('/');
}

/** Completes the TOTP or recovery-code step. */
export async function completeMfa(
  previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const ticket = formString(formData, 'mfaTicket');
  // Trimmed: authenticator apps and password managers routinely paste a code with a trailing space,
  // and refusing that reads as "the code is wrong".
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
      // A bad code leaves the ticket usable until its attempt cap, so it is carried forward — dropping
      // it would force a fresh password entry after one typo.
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

  redirect('/');
}

/**
 * Signs out. Revoke first, then clear — the other order discards the token needed to authenticate the
 * revocation, leaving a live session on the server the person believes they ended.
 */
export async function signOut(): Promise<void> {
  try {
    await api<void>('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Already expired, revoked, or the API is unreachable. The local cookies still have to go.
  }
  await clearSession();
  redirect('/login');
}
