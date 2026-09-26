'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { isCountryCode, preferredLocale } from '@/lib/locale-options';
import { api, ApiError } from '@/lib/api';
import { setSession, clearSession, getAccessToken, toSessionTokens } from '@/lib/session';
import { setMfaChallenge, readMfaChallenge, clearMfaChallenge } from '@/lib/mfa-challenge';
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
  /** A non-error outcome to announce, e.g. "if that address is registered, a link is on its way". */
  notice?: string;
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
    const ticket = outcome.mfa?.mfaTicket;
    if (!ticket) {
      // The server said a factor is required and did not say how to provide one. Surfaced rather than
      // guessed at, because the only guess available is "sign them in anyway".
      return {
        error: 'The second-factor step could not be started. Try signing in again.',
        code: 'MFA_TICKET_MISSING',
      };
    }
    if (
      !(await setMfaChallenge({
        ticket,
        methods: [...(outcome.mfa?.methods ?? [])],
        expiresAt: outcome.mfa?.expiresAt,
      }))
    ) {
      return {
        error: 'Signed in, but the next step could not be saved. Check that cookies are enabled.',
        code: 'SESSION_NOT_PERSISTED',
      };
    }
    redirect('/login/mfa');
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
  const countryCode = field(data, 'countryCode')?.toUpperCase();
  const timezone = field(data, 'timezone');
  const locale = preferredLocale((await headers()).get('accept-language'));

  if (!handle || !displayName || !email || typeof password !== 'string' || !birthDate) {
    return { error: 'Fill in every field to create your account.' };
  }
  if (!isCountryCode(countryCode)) {
    return { error: 'Choose the country you live in.' };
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
        // The country decides the privacy region server-side (`CountryRegions`), so no region is sent: a
        // client-chosen region beside a country could only ever disagree with it.
        countryCode,
        // The browser's language and zone. Both are editable later in Settings; neither is invented here.
        // Absent values are omitted so the API applies its own defaults rather than a guess from this app.
        ...(locale ? { locale } : {}),
        ...(timezone ? { timezone } : {}),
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

// ------------------------------------------------------------------ second factor

/**
 * Persists the session an `AUTHENTICATED` login response carries, or explains why it cannot.
 *
 * @returns `null` on success, so the caller can redirect outside any try block
 */
async function persistAuthenticated(outcome: LoginResponse): Promise<FormState | null> {
  if (outcome.status !== 'AUTHENTICATED' || !outcome.tokens) {
    return {
      error: 'Nexora returned a sign-in result this app does not understand.',
      code: 'UNEXPECTED_LOGIN_STATUS',
    };
  }
  const tokens = toSessionTokens(outcome.tokens);
  if (!tokens) {
    return {
      error: 'Nexora signed you in but did not return a session. Try again.',
      code: 'TOKENS_MISSING',
    };
  }
  if (!(await setSession(tokens))) {
    return {
      error: 'Signed in, but the session could not be saved. Check that cookies are enabled.',
      code: 'SESSION_NOT_PERSISTED',
    };
  }
  await clearMfaChallenge();
  return null;
}

/**
 * The ticket is dead — expired, burned by too many attempts, or presented from another browser.
 * `SESSION_REVOKED` is what the server says for all three, deliberately without saying which.
 */
async function ticketGone(): Promise<FormState> {
  await clearMfaChallenge();
  return {
    error: 'That sign-in attempt has expired. Enter your password again to start a new one.',
    code: 'MFA_TICKET_EXPIRED',
  };
}

/** Completes sign-in with an authenticator code or a recovery code. */
export async function completeMfa(_previous: FormState, data: FormData): Promise<FormState> {
  const challenge = await readMfaChallenge();
  if (!challenge) {
    return ticketGone();
  }
  // Spaces and dashes removed: authenticator apps display "123 456" and recovery codes are often
  // copied with their separators, and refusing either reads to the user as "the code is wrong".
  const code = field(data, 'code')?.replace(/[\s]/g, '');
  if (!code || code.length < 6) {
    return { error: 'Enter the six-digit code from your authenticator app, or a recovery code.' };
  }

  let outcome: LoginResponse;
  try {
    outcome = await api<LoginResponse>('/api/v1/auth/mfa', {
      method: 'POST',
      anonymous: true,
      body: { mfaTicket: challenge.ticket, code },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'SESSION_REVOKED') {
        return ticketGone();
      }
      // A wrong code leaves the ticket usable until its attempt cap, so the cookie is kept — dropping it
      // would force the password again after one typo.
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }

  const failed = await persistAuthenticated(outcome);
  if (failed) {
    return failed;
  }
  redirect('/feed');
}

/** Abandons the second-factor step and returns to the password screen. */
export async function cancelMfa(): Promise<void> {
  await clearMfaChallenge();
  redirect('/login');
}

export interface PasskeyAssertionOptions {
  challenge: string;
  rpId: string;
  timeoutMs: number;
  allowCredentials: { id: string; transports: string[] }[];
  userVerification: string;
}

/**
 * Starts a passkey assertion for the pending sign-in.
 *
 * Returns only what `navigator.credentials.get` needs. The ticket stays in its httpOnly cookie and is
 * attached here, server-side, so the browser never holds it.
 */
export async function beginPasskeySignIn(): Promise<
  { ok: true; options: PasskeyAssertionOptions } | { ok: false; error: string; code?: string }
> {
  const challenge = await readMfaChallenge();
  if (!challenge) {
    const gone = await ticketGone();
    return { ok: false, error: gone.error ?? '', code: gone.code };
  }
  try {
    const options = await api<PasskeyAssertionOptions>('/api/v1/auth/webauthn/assertion/options', {
      method: 'POST',
      anonymous: true,
      body: { mfaTicket: challenge.ticket },
    });
    return { ok: true, options };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'SESSION_REVOKED') {
        const gone = await ticketGone();
        return { ok: false, error: gone.error ?? '', code: gone.code };
      }
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not reach Nexora. Check your connection and try again.' };
  }
}

/**
 * Finishes a passkey assertion. `response` is the spec's `AuthenticationResponseJSON`, serialised.
 *
 * On success this redirects, so the caller only ever sees a failure.
 */
export async function finishPasskeySignIn(response: string): Promise<FormState> {
  const challenge = await readMfaChallenge();
  if (!challenge) {
    return ticketGone();
  }
  if (typeof response !== 'string' || response.length === 0 || response.length > 20_000) {
    return { error: 'Your passkey did not return a usable response. Try again.' };
  }

  let outcome: LoginResponse;
  try {
    outcome = await api<LoginResponse>('/api/v1/auth/webauthn/assertion', {
      method: 'POST',
      anonymous: true,
      body: { mfaTicket: challenge.ticket, response },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'SESSION_REVOKED') {
        return ticketGone();
      }
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }

  const failed = await persistAuthenticated(outcome);
  if (failed) {
    return failed;
  }
  redirect('/feed');
}

// ------------------------------------------------------------------ recovery

/**
 * Starts a password reset.
 *
 * The API answers `202` whether or not the address has an account, with equalised work, so this reports
 * the same notice either way. Saying "no account with that email" here would undo the server's
 * anti-enumeration control from the client side.
 */
export async function requestPasswordReset(
  _previous: FormState,
  data: FormData,
): Promise<FormState> {
  const email = field(data, 'email');
  if (!email?.includes('@')) {
    return { error: 'Enter the email address on your account.' };
  }
  try {
    await api<void>('/api/v1/auth/password/forgot', {
      method: 'POST',
      anonymous: true,
      body: { email },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      // Rate limiting is the one refusal worth passing through: it tells the user to wait rather than
      // retry, and it is the same for every address, so it reveals nothing.
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }
  return {
    notice:
      'If an account uses that address, a reset link is on its way. It works once and expires soon — check your spam folder if it does not arrive.',
  };
}

/** Sets a new password with the emailed token. Ends every session on the server. */
export async function resetPassword(_previous: FormState, data: FormData): Promise<FormState> {
  const token = field(data, 'token');
  const password = data.get('password');
  const confirm = data.get('confirm');

  if (!token) {
    return {
      error:
        'This reset link is incomplete. Open the link from the email again, or request a new one.',
    };
  }
  if (typeof password !== 'string' || password.length === 0) {
    return { error: 'Choose a new password.' };
  }
  if (password !== confirm) {
    // Checked here because a mistyped new password is the one error the server cannot catch, and the
    // user would then be locked out by a password they never meant to set.
    return { error: 'The two passwords do not match.' };
  }

  try {
    await api<void>('/api/v1/auth/password/reset', {
      method: 'POST',
      anonymous: true,
      body: { token, newPassword: password },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }

  // Any session this browser held was ended by the reset. Clearing locally means the next screen is an
  // honest sign-in rather than a page that fails on its first call.
  await clearSession();
  redirect('/login?reset=1');
}

/** Sends a fresh verification code. Uniform response, like registration. */
export async function resendVerification(_previous: FormState, data: FormData): Promise<FormState> {
  const email = field(data, 'email');
  if (!email?.includes('@')) {
    return { error: 'Enter the email address you signed up with.' };
  }
  try {
    await api<void>('/api/v1/auth/resend-verification', {
      method: 'POST',
      anonymous: true,
      body: { email },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message, code: error.code };
    }
    return { error: 'We could not reach Nexora. Check your connection and try again.' };
  }
  return {
    notice:
      'If that address is waiting to be verified, a new code is on its way. Use the newest one.',
  };
}
