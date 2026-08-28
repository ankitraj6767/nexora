'use server';

import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { setSession, clearSession, getAccessToken, toSessionTokens } from '@/lib/session';
import type { LoginResponse, TokenResponse } from '@/lib/types';

/**
 * Authentication, as Server Actions.
 *
 * Server Actions rather than client fetches because the tokens live in httpOnly cookies, which
 * only server code can write. That also means the credential never crosses into JavaScript at
 * any point: the password goes from the form POST straight to the API.
 *
 * Every action returns a `FormState` rather than throwing. A thrown error in an action produces
 * Next's error boundary — a full-page crash for a wrong password, which is a bug the user has to
 * recover from rather than a message they can act on.
 */

export interface FormState {
  error?: string;
  /** The server's `ErrorCode`, so a caller can branch without matching on prose. */
  code?: string;
  /** Set when the flow needs another step, e.g. email verification. */
  next?: string;
}

/** `undefined` for a field the user left empty, so validation is explicit rather than "". */
function field(data: FormData, name: string): string | undefined {
  const value = data.get(name);
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  return value.trim();
}

export async function signIn(_previous: FormState, data: FormData): Promise<FormState> {
  const identifier = field(data, 'identifier');
  const password = data.get('password');

  if (!identifier || typeof password !== 'string' || password === '') {
    return { error: 'Enter your email or username and your password.' };
  }

  let outcome: LoginResponse;
  try {
    outcome = await api<LoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      anonymous: true,
      body: { identifier, password },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      // The server returns one uniform message for unknown-account and wrong-password, with
      // equalised timing. Passing it through unchanged preserves that; "no such user" here would
      // undo an anti-enumeration control the backend went to trouble to build.
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }

  if (outcome.status === 'MFA_REQUIRED') {
    // The MFA screen is not built yet. Saying so is the honest outcome — the alternative is
    // signing the user in without the second factor they enrolled, which would silently
    // downgrade their account security.
    return {
      error: 'This account uses two-factor authentication, which this web app cannot complete yet.',
      code: 'MFA_NOT_SUPPORTED_IN_WEB',
    };
  }

  // Tokens are nested under `tokens` and only present when the status is AUTHENTICATED. Checking
  // explicitly rather than trusting the type: this response is exactly where a hand-written type
  // drifted from the server before, and the failure was silent.
  if (outcome.status !== 'AUTHENTICATED' || !outcome.tokens) {
    return {
      error: 'Nexora returned a sign-in result this app does not understand.',
      code: 'UNEXPECTED_LOGIN_STATUS',
    };
  }

  // Narrowed explicitly. The generated envelope has every field optional, so this is the step that
  // proves a real token arrived — the step whose absence previously wrote an empty cookie and called
  // it a successful sign-in.
  const tokens = toSessionTokens(outcome.tokens);
  if (!tokens) {
    return {
      error: 'Nexora signed you in but did not return a session. Try again.',
      code: 'TOKENS_MISSING',
    };
  }

  // A failed cookie write is reported, not ignored. Falling through to the redirect would send
  // the user to /feed with no session, which bounces straight back to /login and reads exactly
  // like "my correct password was rejected". Cookie writes are permitted in a Server Action, so
  // this failing means something is genuinely misconfigured and should be visible.
  if (!(await setSession(tokens))) {
    return {
      error: 'Signed in, but the session could not be saved. Check that cookies are enabled.',
      code: 'SESSION_NOT_PERSISTED',
    };
  }

  redirect('/feed');
}

export async function register(_previous: FormState, data: FormData): Promise<FormState> {
  const handle = field(data, 'handle');
  const displayName = field(data, 'displayName');
  const email = field(data, 'email');
  const password = data.get('password');
  const birthDate = field(data, 'birthDate');

  if (!handle || !displayName || !email || typeof password !== 'string' || !birthDate) {
    return { error: 'Fill in every field to create your account.' };
  }

  try {
    await api<void>('/api/v1/auth/register', {
      method: 'POST',
      anonymous: true,
      body: {
        handle,
        displayName,
        email,
        password,
        birthDate,
        // Sent because the API requires them. Hardcoded here, which is a real gap: onboarding is
        // where a user should choose these, and that screen does not exist yet.
        region: 'IN',
        locale: 'en-IN',
        timezone: 'Asia/Kolkata',
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }

  // 202, always, whether or not the address was already taken — the response is identical by
  // design. So the next screen asks for the code rather than claiming an account was created.
  redirect(`/verify?email=${encodeURIComponent(email)}`);
}

export async function verifyEmail(_previous: FormState, data: FormData): Promise<FormState> {
  const email = field(data, 'email');
  const code = field(data, 'code');

  if (!email || !code) {
    return { error: 'Enter the six-digit code from your email.' };
  }

  let envelope: TokenResponse;
  try {
    // Flat here, unlike login: verify-email returns the token envelope directly.
    envelope = await api<TokenResponse>('/api/v1/auth/verify-email', {
      method: 'POST',
      anonymous: true,
      body: { email, code },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }

  const tokens = toSessionTokens(envelope);
  if (!tokens) {
    return {
      error: 'Your email was verified but Nexora did not return a session. Try signing in.',
      code: 'TOKENS_MISSING',
    };
  }

  // Outside the try, so a cookie-write problem is not reported as "we could not reach Nexora".
  // Attributing a local failure to the network sends people to debug their connection.
  if (!(await setSession(tokens))) {
    return {
      error: 'Verified, but the session could not be saved. Check that cookies are enabled.',
      code: 'SESSION_NOT_PERSISTED',
    };
  }

  redirect('/feed');
}

/**
 * Signs out.
 *
 * Revokes server-side first, then clears the cookies. That order matters: clearing first would
 * discard the token needed to authenticate the revocation, leaving a live session on the server
 * that the user believes they ended — the difference between signing out and appearing to.
 */
export async function signOut(): Promise<void> {
  const token = await getAccessToken();

  if (token) {
    try {
      await api<void>('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // A failed revocation must not strand the user in a signed-in UI. The local cookies are
      // cleared regardless; the server-side session expires on its own TTL.
    }
  }

  await clearSession();
  redirect('/login');
}
