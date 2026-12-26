'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { isCountryCode, preferredLocale } from '@/lib/locale-options';
import { api, ApiError } from '@/lib/api';
import {
  setSession,
  clearSession,
  getAccessToken,
  getRefreshToken,
  toSessionTokens,
} from '@/lib/session';
import { readMfaChallenge, clearMfaChallenge } from '@/lib/mfa-challenge';
import {
  clearDeviceChallenge,
  readDeviceChallenge,
  setDeviceChallenge,
} from '@/lib/device-challenge';
import type { LoginResponse } from '@/lib/types';
import {
  returningOnboardingDestination,
  signupOnboardingDestination,
} from '@/lib/onboarding-session';
import { applyLoginOutcome } from '@/lib/login-outcome';
import { clearInviteToken, readInviteToken, setInviteToken } from '@/lib/invite-cookie';
import { queueAnalyticsEvent } from '@/lib/analytics/pending';
import type { LoginMethod } from '@/lib/analytics/catalogue';
import {
  completeAuthJson,
  confirmedEmailPending,
  confirmedEmailSession,
} from './email-registration-receipts';
import {
  confirmedPhoneRegistrationPending,
  registrationPhone,
} from './phone-registration-receipts';
import { confirmedPhoneSignInRequest } from './phone-signin-receipts';
import { confirmedLoginReceipt } from '@/lib/login-receipts';
import { localLogoutVerified, logoutPath } from '@/lib/logout-status';
import { confirmedPasskeyLoginOptions } from '@/lib/passkey-login-receipts';

/** Shown when the API could not be reached at all: a network failure, not a refusal. */
const UNREACHABLE = `We could not reach ${brand.name}. Check your connection and try again.`;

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
  let whole = false;
  try {
    outcome = await api<LoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      anonymous: true,
      body: { identifier, password },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      // The server returns one uniform message for unknown-account and wrong-password, with
      // equalised timing. Passing it through unchanged preserves that; "no such user" here would
      // undo an anti-enumeration control the backend went to trouble to build.
      return { error: error.message, code: error.code };
    }
    return { error: UNREACHABLE };
  }

  if (!whole)
    return {
      error: 'We could not confirm sign-in. Try signing in again.',
      code: 'UNEXPECTED_LOGIN_STATUS',
    };
  return finishLogin(outcome, 'password');
}

/**
 * What every first-factor step shares once the API has answered: on to the second factor, or into the app.
 * Used by the password and the text-message sign-in, so the checks below cannot drift between them.
 */
async function finishLogin(outcome: unknown, method: LoginMethod): Promise<FormState> {
  const receipt = confirmedLoginReceipt(outcome);
  if (!receipt)
    return {
      error: 'We could not confirm sign-in. Try signing in again.',
      code: 'UNEXPECTED_LOGIN_STATUS',
    };
  const applied = await applyLoginOutcome(outcome);
  if ('error' in applied) {
    return applied;
  }
  // Signed in unless a second factor is still owed; `completeMfa` records that case.
  if (receipt.status === 'AUTHENTICATED') {
    await queueAnalyticsEvent('login_completed', { method, mfaUsed: false });
  }
  redirect(applied.next);
}

const REGISTRATION_REVIEW = 'REGISTRATION_REVIEW';
const VERIFICATION_REVIEW = 'VERIFICATION_REVIEW';
function verifyEmailPath(email: string): string {
  return `/verify?email=${encodeURIComponent(email)}`;
}
function registrationReview(email: string): FormState {
  return {
    code: REGISTRATION_REVIEW,
    error:
      'We could not confirm registration. Check your email for a verification code before trying to register again, or sign in if you already have an account.',
    next: verifyEmailPath(email),
  };
}
function verificationReview(email: string): FormState {
  return {
    code: VERIFICATION_REVIEW,
    error:
      'We could not confirm verification. Try signing in, or check for a fresh verification code before trying again. Do not repeat the same uncertain code.',
    next: verifyEmailPath(email),
  };
}

export async function register(previous: FormState, data: FormData): Promise<FormState> {
  if (previous.code === REGISTRATION_REVIEW) return previous;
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
  // From the `/join/[token]` landing, via its httpOnly cookie. The server ignores a token that is not live,
  // so it is sent as-is; only its shape is checked, because a malformed one would be refused outright.
  const inviteToken = await readInviteToken();

  try {
    let whole = false;
    const receipt = await api<unknown>('/api/v1/auth/register', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 202,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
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
        ...(inviteToken ? { inviteToken } : {}),
      },
    });
    if (!whole || !confirmedEmailPending(receipt, email)) return registrationReview(email);
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { error: error.message, code: error.code };
    }
    return registrationReview(email);
  }

  // The server now holds the redemption as pending and completes it on verification, so the browser has no
  // further use for the token. Kept on a refusal above, so correcting a field does not lose the invite.
  await clearInviteToken();
  await queueAnalyticsEvent('registration_started', { method: 'email' });

  // 202, always, whether or not the address was already taken — the response is identical by
  // design. So the next screen asks for the code rather than claiming an account was created.
  redirect(verifyEmailPath(email));
}

/**
 * "Create your account" on an invite landing: remembers the link in its `/register` cookie and moves on.
 *
 * Called from an inline action on the landing page that closes over the token; Next encrypts closed-over
 * values, so the token is never written into the page's HTML in the clear. A token that is not token-shaped
 * is dropped here, and the visitor still reaches the ordinary sign-up form.
 */
export async function acceptInvite(token: string): Promise<void> {
  await setInviteToken(token);
  redirect('/register');
}

export async function verifyEmail(previous: FormState, data: FormData): Promise<FormState> {
  if (previous.code === VERIFICATION_REVIEW) return previous;
  const email = field(data, 'email');
  const code = field(data, 'code');

  if (!email || !code || !/^\d{6}$/.test(code)) {
    return { error: 'Enter the six-digit code from your email.' };
  }

  let envelope: unknown;
  let whole = false;
  try {
    // Flat here, unlike login: verify-email returns the token envelope directly.
    envelope = await api<unknown>('/api/v1/auth/verify-email', {
      method: 'POST',
      anonymous: true,
      body: { email, code },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { error: error.message, code: error.code };
    }
    return verificationReview(email);
  }

  if (!whole || !confirmedEmailSession(envelope)) return verificationReview(email);
  const tokens = toSessionTokens(envelope);
  if (!tokens) return verificationReview(email);

  // An exact native receipt was returned. A local cookie failure is not a reason to
  // consume the verification code again or announce an authenticated session.
  let persisted = false;
  try {
    persisted = await setSession(tokens);
  } catch {
    /* review the known native outcome */
  }
  if (!persisted) {
    return {
      error: 'Your email was verified, but the session could not be saved. Try signing in again.',
      code: VERIFICATION_REVIEW,
    };
  }

  await queueAnalyticsEvent('registration_completed', { method: 'email' });
  redirect(await signupOnboardingDestination());
}

/**
 * Signs out.
 *
 * Revokes server-side first, then clears the cookies. That order matters: clearing first would
 * discard the token needed to authenticate the revocation, leaving a live session on the server
 * that the user believes they ended — the difference between signing out and appearing to.
 */
export async function signOut(): Promise<void> {
  let remoteConfirmed = false;
  try {
    const [access, refresh] = await Promise.all([getAccessToken(), getRefreshToken()]);
    remoteConfirmed = !access && !refresh;
    if (access) {
      // Preserve the API helper's existing one refresh on explicit unauthenticated 401,
      // not a retry on a lost response. No other successful status proves revocation.
      await api<void>('/api/v1/auth/logout', {
        method: 'POST',
        expectedStatus: 204,
        rejectRedirect: true,
      });
      remoteConfirmed = true;
    }
  } catch {
    // The remote outcome is uncertain; still remove this browser's credentials.
    remoteConfirmed = false;
  }
  try {
    await clearSession();
  } catch {
    /* verify both cookies independently below */
  }
  const localCleared = await localLogoutVerified();
  redirect(logoutPath(remoteConfirmed, localCleared));
}

// ------------------------------------------------------------------ second factor

const LOGIN_REVIEW = 'LOGIN_REVIEW';
function loginReview(
  error = 'We could not confirm sign-in. Start a fresh sign-in rather than repeating an uncertain code or assertion.',
): FormState {
  return { code: LOGIN_REVIEW, error };
}
/** Persists only an exact authenticated response; callers redirect outside catch on success. */
async function persistAuthenticated(outcome: unknown): Promise<FormState | null> {
  const receipt = confirmedLoginReceipt(outcome);
  if (receipt?.status !== 'AUTHENTICATED') return loginReview();
  const tokens = toSessionTokens(receipt.tokens);
  if (!tokens) return loginReview();
  let persisted = false;
  try {
    persisted = await setSession(tokens);
  } catch {
    /* exact native response, local failure */
  }
  if (!persisted)
    return loginReview(
      'Signed in, but the session could not be saved. Check that cookies are enabled and start a fresh sign-in.',
    );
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
export async function completeMfa(previous: FormState, data: FormData): Promise<FormState> {
  if (previous.code === LOGIN_REVIEW) return previous;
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

  let outcome: unknown;
  let whole = false;
  try {
    outcome = await api<unknown>('/api/v1/auth/mfa', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
      body: { mfaTicket: challenge.ticket, code },
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      if (error.code === 'SESSION_REVOKED') {
        return ticketGone();
      }
      if (error.code === 'ACCOUNT_RESTRICTED') {
        await clearMfaChallenge();
        return loginReview(error.message);
      }
      // A wrong code leaves the ticket usable until its attempt cap, so the cookie is kept — dropping it
      // would force the password again after one typo.
      return { error: error.message, code: error.code };
    }
    await clearMfaChallenge();
    return loginReview();
  }

  const failed = whole ? await persistAuthenticated(outcome) : loginReview();
  if (failed) {
    await clearMfaChallenge();
    return failed;
  }
  await queueAnalyticsEvent('login_completed', { mfaUsed: true });
  redirect(await returningOnboardingDestination());
}

// ------------------------------------------------------------------ new-device verification

async function deviceTicketGone(): Promise<FormState> {
  await clearDeviceChallenge();
  return {
    error: 'That sign-in attempt has expired. Enter your password again to start a new one.',
    code: 'DEVICE_TICKET_EXPIRED',
  };
}

/**
 * Completes a sign-in the API held for new-device verification, with the code it sent to the account's verified
 * contact. `SESSION_REVOKED` means the ticket is dead (expired, used up, or from another browser); a wrong code
 * leaves it usable until its attempt cap, so the cookie is kept.
 */
export async function completeDeviceVerification(
  previous: FormState,
  data: FormData,
): Promise<FormState> {
  if (previous.code === LOGIN_REVIEW) return previous;
  const challenge = await readDeviceChallenge();
  if (!challenge) {
    return deviceTicketGone();
  }
  const code = field(data, 'code')?.replace(/\s/g, '');
  if (!code || !/^[0-9]{6}$/.test(code)) {
    return { error: 'Enter the six-digit code we sent you.' };
  }

  let outcome: unknown;
  let whole = false;
  try {
    outcome = await api<unknown>('/api/v1/auth/login/device/verify', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
      body: { deviceTicket: challenge.ticket, code },
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      if (error.code === 'SESSION_REVOKED') {
        return deviceTicketGone();
      }
      if (error.code === 'ACCOUNT_RESTRICTED') {
        await clearDeviceChallenge();
        return loginReview(error.message);
      }
      return { error: error.message, code: error.code };
    }
    await clearDeviceChallenge();
    return loginReview();
  }

  const failed = whole ? await persistAuthenticated(outcome) : loginReview();
  if (failed) {
    await clearDeviceChallenge();
    return failed;
  }
  await clearDeviceChallenge();
  await queueAnalyticsEvent('login_completed', { method: 'password', mfaUsed: false });
  redirect(await returningOnboardingDestination());
}

/** Sends a fresh code on the same ticket. The API caps this per ticket and meters it per account. */
export async function resendDeviceCode(previous: FormState): Promise<FormState> {
  if (previous.code === LOGIN_REVIEW) return previous;
  const challenge = await readDeviceChallenge();
  if (!challenge) {
    return deviceTicketGone();
  }
  let outcome: unknown;
  let whole = false;
  try {
    outcome = await api<unknown>('/api/v1/auth/login/device/resend', {
      method: 'POST',
      anonymous: true,
      body: { deviceTicket: challenge.ticket },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      if (error.code === 'SESSION_REVOKED') {
        return deviceTicketGone();
      }
      if (error.code === 'ACCOUNT_RESTRICTED') {
        await clearDeviceChallenge();
        return loginReview(error.message);
      }
      return { error: error.message, code: error.code };
    }
    await clearDeviceChallenge();
    return loginReview();
  }
  const receipt = whole ? confirmedLoginReceipt(outcome) : null;
  if (
    receipt?.status !== 'DEVICE_VERIFICATION_REQUIRED' ||
    receipt.device.ticket !== challenge.ticket
  ) {
    await clearDeviceChallenge();
    return loginReview();
  }
  let persisted = false;
  try {
    persisted = await setDeviceChallenge(receipt.device);
  } catch {
    /* review before using another code */
  }
  if (!persisted) {
    await clearDeviceChallenge();
    return loginReview(
      'A new code was requested, but this browser could not save the verification step. Start a fresh sign-in.',
    );
  }
  return { notice: 'A new code is on its way.' };
}

/** Abandons new-device verification and returns to the password screen. */
export async function cancelDeviceVerification(): Promise<void> {
  await clearDeviceChallenge();
  redirect('/login');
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
  if (!challenge.methods.includes('webauthn')) {
    return {
      ok: false,
      error: 'A passkey was not offered for this sign-in. Use another available factor.',
      code: 'MFA_FACTOR_UNAVAILABLE',
    };
  }
  try {
    let whole = false;
    const raw = await api<unknown>('/api/v1/auth/webauthn/assertion/options', {
      method: 'POST',
      anonymous: true,
      body: { mfaTicket: challenge.ticket },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
    const options = whole ? confirmedPasskeyLoginOptions(raw, 'mfa') : null;
    if (!options)
      return {
        ok: false,
        error: 'We could not confirm passkey options. Try again.',
        code: 'UNEXPECTED_LOGIN_STATUS',
      };
    return { ok: true, options };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'SESSION_REVOKED') {
        const gone = await ticketGone();
        return { ok: false, error: gone.error ?? '', code: gone.code };
      }
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: UNREACHABLE };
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

  let outcome: unknown;
  let whole = false;
  try {
    outcome = await api<unknown>('/api/v1/auth/webauthn/assertion', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
      body: { mfaTicket: challenge.ticket, response },
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      if (error.code === 'SESSION_REVOKED') {
        return ticketGone();
      }
      if (error.code === 'ACCOUNT_RESTRICTED') {
        await clearMfaChallenge();
        return loginReview(error.message);
      }
      return { error: error.message, code: error.code };
    }
    await clearMfaChallenge();
    return loginReview();
  }

  const failed = whole ? await persistAuthenticated(outcome) : loginReview();
  if (failed) {
    await clearMfaChallenge();
    return failed;
  }
  await queueAnalyticsEvent('login_completed', { mfaUsed: true });
  redirect(await returningOnboardingDestination());
}

// ------------------------------------------------------------------ recovery

const RECOVERY_REVIEW = 'RECOVERY_REVIEW';
const resetReview: FormState = {
  code: RECOVERY_REVIEW,
  error:
    'We could not confirm the password change. Try signing in with the new password, or request a fresh reset. Do not reuse this link or code.',
};
const resetRequestReview: FormState = {
  code: RECOVERY_REVIEW,
  error:
    'We could not confirm the reset request. Check your messages before requesting a fresh reset.',
};

/** Only a native, explicit refusal permits correction and resubmission in this form. */
function knownAuthRefusal(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 425 &&
    error.code !== 'UNKNOWN'
  );
}

async function finishConfirmedReset(): Promise<FormState> {
  // The password change already committed. A local cookie failure cannot undo it or justify
  // replaying a one-use credential. Keep the existing fresh-login transition on success.
  try {
    if (!(await clearSession())) {
      return {
        code: RECOVERY_REVIEW,
        notice:
          'Your password was changed, but this browser could not finish signing out. Open sign-in again.',
      };
    }
  } catch {
    return {
      code: RECOVERY_REVIEW,
      notice:
        'Your password was changed, but this browser could not finish signing out. Open sign-in again.',
    };
  }
  redirect('/login?reset=1');
}

/**
 * Starts a password reset.
 *
 * The API answers `202` whether or not the address has an account, with equalised work, so this reports
 * the same notice either way. Saying "no account with that email" here would undo the server's
 * anti-enumeration control from the client side.
 */
export async function requestPasswordReset(
  previous: FormState,
  data: FormData,
): Promise<FormState> {
  if (previous.code === RECOVERY_REVIEW) return previous;
  const email = field(data, 'email');
  if (!email?.includes('@')) {
    return { error: 'Enter the email address on your account.' };
  }
  try {
    const receipt = await api<void>('/api/v1/auth/password/forgot', {
      method: 'POST',
      anonymous: true,
      body: { email },
      expectedStatus: 202,
      rejectRedirect: true,
      noRetry: true,
    });
    if (receipt !== undefined) return resetRequestReview;
  } catch (error) {
    if (knownAuthRefusal(error)) {
      // Rate limiting is the one refusal worth passing through: it tells the user to wait rather than
      // retry, and it is the same for every address, so it reveals nothing.
      return { error: error.message, code: error.code };
    }
    return resetRequestReview;
  }
  return {
    notice:
      'If an account uses that address, a reset link is on its way. It works once and expires soon — check your spam folder if it does not arrive.',
  };
}

/** Sets a new password with the emailed token. Ends every session on the server. */
export async function resetPassword(previous: FormState, data: FormData): Promise<FormState> {
  if (previous.code === RECOVERY_REVIEW) return previous;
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
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { error: error.message, code: error.code };
    }
    return resetReview;
  }

  // The reset ended the target account’s sessions. Clear this browser’s local session before sign-in.
  return finishConfirmedReset();
}

/** Sends a fresh verification code. Uniform response, like registration. */
export async function resendVerification(previous: FormState, data: FormData): Promise<FormState> {
  if (previous.code === VERIFICATION_REVIEW) return previous;
  const email = field(data, 'email');
  if (!email?.includes('@')) {
    return { error: 'Enter the email address you signed up with.' };
  }
  try {
    let whole = false;
    const receipt = await api<unknown>('/api/v1/auth/resend-verification', {
      method: 'POST',
      anonymous: true,
      body: { email },
      expectedStatus: 202,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
    if (!whole || !confirmedEmailPending(receipt, email))
      return {
        ...verificationReview(email),
        error:
          'We could not confirm the verification request. Check your inbox before requesting a fresh code.',
      };
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { error: error.message, code: error.code };
    }
    return {
      ...verificationReview(email),
      error:
        'We could not confirm the verification request. Check your inbox before requesting a fresh code.',
    };
  }
  return {
    notice:
      'If that address is waiting to be verified, a new code is on its way. Use the newest one.',
  };
}

// ------------------------------------------------------------------ phone sign-in

const PHONE_SIGNIN_REVIEW = 'PHONE_SIGNIN_REVIEW';
function phoneSignInReview(): FormState {
  return {
    code: PHONE_SIGNIN_REVIEW,
    error:
      'We could not confirm sign-in. Start a fresh sign-in attempt instead of repeating an uncertain code.',
    next: '/login/phone',
  };
}
/**
 * Texts a sign-in code. The server answers identically whether or not the number is on an account, and its
 * notice is shown as-is — any other wording here would undo that.
 */
export async function requestPhoneSignIn(phone: string): Promise<{
  ok: boolean;
  phone?: string;
  notice?: string;
  validFor?: string;
  error?: string;
  code?: string;
}> {
  const number = registrationPhone(phone);
  if (!number) {
    return { ok: false, error: 'Enter your phone number with the country code.' };
  }
  try {
    let whole = false;
    const result = await api<unknown>('/api/v1/auth/login/phone', {
      method: 'POST',
      anonymous: true,
      body: { phone: number },
      expectedStatus: 202,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
    const receipt = whole ? confirmedPhoneSignInRequest(result) : null;
    if (!receipt)
      return {
        ok: false,
        code: PHONE_SIGNIN_REVIEW,
        error:
          'We could not confirm the sign-in request. Check your text messages before requesting a fresh code.',
      };
    return { ok: true, phone: number, ...receipt };
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { ok: false, error: error.fieldMessage('phone') ?? error.message, code: error.code };
    }
    return {
      ok: false,
      code: PHONE_SIGNIN_REVIEW,
      error:
        'We could not confirm the sign-in request. Check your text messages before requesting a fresh code.',
    };
  }
}

/** Redeems the texted code, then continues exactly as a correct password would. */
export async function verifyPhoneSignIn(previous: FormState, data: FormData): Promise<FormState> {
  if (previous.code === PHONE_SIGNIN_REVIEW) return previous;
  const phone = registrationPhone(field(data, 'phone') ?? '');
  const code = field(data, 'code')?.replace(/\s/g, '');
  if (!phone || !code || !/^\d{6}$/.test(code)) {
    return { error: 'Enter the six-digit code from the text message.' };
  }
  let outcome: LoginResponse;
  let whole = false;
  try {
    outcome = await api<LoginResponse>('/api/v1/auth/login/phone/verify', {
      method: 'POST',
      anonymous: true,
      body: { phone, code },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { error: error.message, code: error.code };
    }
    return phoneSignInReview();
  }
  if (!whole || !confirmedLoginReceipt(outcome)) return phoneSignInReview();
  // A valid native MFA/device challenge still requires its real second step. If local
  // persistence fails, the consumed phone code cannot start that step again.
  let applied: Awaited<ReturnType<typeof applyLoginOutcome>>;
  try {
    applied = await applyLoginOutcome(outcome);
  } catch {
    return phoneSignInReview();
  }
  if ('error' in applied) return { ...phoneSignInReview(), error: applied.error };
  if (outcome.status === 'AUTHENTICATED')
    await queueAnalyticsEvent('login_completed', { method: 'phone', mfaUsed: false });
  redirect(applied.next);
}

// ------------------------------------------------------------------ phone-first registration and recovery

/**
 * The number as typed, with the separators people put in (`+91 98765-43210`) removed. The server parses and
 * refuses anything that is still not a number it will text; this only keeps the start and verify steps sending
 * the identical string, because the code is bound to it.
 */
function phoneNumber(raw: string | undefined): string | undefined {
  const compact = raw?.replace(/[\s\-().]/g, '');
  return compact && /^\+?\d{6,20}$/.test(compact) ? compact : undefined;
}

const PHONE_REGISTRATION_REVIEW = 'PHONE_REGISTRATION_REVIEW';
function phoneRegistrationReview(): FormState {
  return {
    code: PHONE_REGISTRATION_REVIEW,
    error:
      'We could not confirm the registration. Try signing in, or check your text messages before starting a fresh registration. Do not repeat an uncertain code.',
    next: '/register/phone',
  };
}

/**
 * Phone-first registration, step one — `POST /auth/register/phone/start`. Texts a code to the number.
 *
 * The server answers `202` with the same body whether or not the number is already on an account (a taken
 * number is texted nothing), so the next step is worded as "if this number can be used, a code is on its way".
 */
export async function startPhoneRegistration(phone: string): Promise<{
  ok: boolean;
  phone?: string;
  destinationHint?: string;
  validForSeconds?: number;
  error?: string;
  code?: string;
}> {
  const number = registrationPhone(phone);
  if (!number) {
    return { ok: false, error: 'Enter your phone number with the country code, like +91.' };
  }
  const locale = preferredLocale((await headers()).get('accept-language'));
  try {
    let whole = false;
    const raw = await api<unknown>('/api/v1/auth/register/phone/start', {
      method: 'POST',
      anonymous: true,
      body: { phoneE164: number, ...(locale ? { locale } : {}) },
      expectedStatus: 202,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
    });
    const sent = whole ? confirmedPhoneRegistrationPending(raw, number) : null;
    if (!sent)
      return {
        ok: false,
        code: PHONE_REGISTRATION_REVIEW,
        error:
          'We could not confirm the registration request. Check your text messages before requesting a fresh code.',
      };
    await queueAnalyticsEvent('registration_started', { method: 'phone' });
    return {
      ok: true,
      phone: number,
      destinationHint: sent.destinationHint,
      validForSeconds: sent.validForSeconds,
    };
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return {
        ok: false,
        error: error.fieldMessage('phoneE164') ?? error.message,
        code: error.code,
      };
    }
    return {
      ok: false,
      code: PHONE_REGISTRATION_REVIEW,
      error:
        'We could not confirm the registration request. Check your text messages before requesting a fresh code.',
    };
  }
}

/**
 * Phone-first registration, step two — `POST /auth/register/phone/verify`. Redeems the code, creates the account
 * and signs in: the response is the same token envelope `/verify-email` returns, and is persisted the same way.
 *
 * The invite, if any, comes from the `nx_invite` httpOnly cookie exactly as on email registration, and is cleared
 * only once the account exists.
 */
export async function verifyPhoneRegistration(
  previous: FormState,
  data: FormData,
): Promise<FormState> {
  if (previous.code === PHONE_REGISTRATION_REVIEW) return previous;
  const phone = registrationPhone(field(data, 'phone') ?? '');
  const code = field(data, 'code')?.replace(/\s/g, '');
  const handle = field(data, 'handle');
  const displayName = field(data, 'displayName');
  const password = data.get('password');
  const birthDate = field(data, 'birthDate');
  const country = field(data, 'countryCode')?.toUpperCase();
  const timezone = field(data, 'timezone');
  const locale = preferredLocale((await headers()).get('accept-language'));

  if (!phone) {
    return { error: 'Start again with your phone number.' };
  }
  if (!code || !/^\d{6}$/.test(code)) {
    return { error: 'Enter the six-digit code from the text message.' };
  }
  if (!handle || !displayName || !birthDate) {
    return { error: 'Fill in every field to create your account.' };
  }
  if (!isCountryCode(country)) {
    return { error: 'Choose the country you live in.' };
  }
  // Optional: without one the account signs in by texted code and can set one later by phone reset.
  const chosenPassword = typeof password === 'string' && password !== '' ? password : undefined;
  const inviteToken = await readInviteToken();

  let envelope: unknown;
  let whole = false;
  try {
    envelope = await api<unknown>('/api/v1/auth/register/phone/verify', {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeAuthJson(headers);
      },
      body: {
        phone,
        code,
        handle,
        displayName,
        birthDate,
        country,
        ...(chosenPassword ? { password: chosenPassword } : {}),
        ...(locale ? { locale } : {}),
        ...(timezone ? { timezone } : {}),
        ...(inviteToken ? { inviteToken } : {}),
      },
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { error: error.message, code: error.code };
    }
    return phoneRegistrationReview();
  }

  if (!whole || !confirmedEmailSession(envelope)) return phoneRegistrationReview();
  const tokens = toSessionTokens(envelope);
  if (!tokens) return phoneRegistrationReview();
  // Only the exact verified account receipt makes the invite redemption final here.
  await clearInviteToken();
  let persisted = false;
  try {
    persisted = await setSession(tokens);
  } catch {
    /* review the known native outcome */
  }
  if (!persisted) {
    return {
      error: 'Your account was created, but the session could not be saved. Try signing in again.',
      code: PHONE_REGISTRATION_REVIEW,
    };
  }
  await queueAnalyticsEvent('registration_completed', { method: 'phone' });
  redirect(await signupOnboardingDestination());
}

/**
 * Starts a password reset by text — `POST /auth/password/forgot/phone`. `202` whether or not the number is on an
 * account, so the same notice is returned either way.
 */
export async function requestPhonePasswordReset(phone: string): Promise<{
  ok: boolean;
  phone?: string;
  error?: string;
  code?: string;
}> {
  const number = phoneNumber(phone);
  if (!number) {
    return { ok: false, error: 'Enter your phone number with the country code, like +91.' };
  }
  const locale = preferredLocale((await headers()).get('accept-language'));
  try {
    const receipt = await api<void>('/api/v1/auth/password/forgot/phone', {
      method: 'POST',
      anonymous: true,
      body: { phone: number, ...(locale ? { locale } : {}) },
      expectedStatus: 202,
      rejectRedirect: true,
      noRetry: true,
    });
    if (receipt !== undefined) return { ok: false, ...resetRequestReview };
    return { ok: true, phone: number };
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { ok: false, error: error.fieldMessage('phone') ?? error.message, code: error.code };
    }
    return { ok: false, ...resetRequestReview };
  }
}

/** Sets a new password with the texted code — `POST /auth/password/reset/phone` (204). Ends every session. */
export async function resetPasswordByPhone(
  previous: FormState,
  data: FormData,
): Promise<FormState> {
  if (previous.code === RECOVERY_REVIEW) return previous;
  const phone = phoneNumber(field(data, 'phone'));
  const code = field(data, 'code')?.replace(/\s/g, '');
  const password = data.get('password');
  const confirm = data.get('confirm');

  if (!phone) {
    return { error: 'Start again with your phone number.' };
  }
  if (!code || !/^\d{6}$/.test(code)) {
    return { error: 'Enter the six-digit code from the text message.' };
  }
  if (typeof password !== 'string' || password.length === 0) {
    return { error: 'Choose a new password.' };
  }
  if (password !== confirm) {
    return { error: 'The two passwords do not match.' };
  }

  try {
    await api<void>('/api/v1/auth/password/reset/phone', {
      method: 'POST',
      anonymous: true,
      body: { phone, code, newPassword: password },
      expectedStatus: 204,
      rejectRedirect: true,
      noRetry: true,
    });
  } catch (error) {
    if (knownAuthRefusal(error)) {
      return { error: error.message, code: error.code };
    }
    return resetReview;
  }

  return finishConfirmedReset();
}
