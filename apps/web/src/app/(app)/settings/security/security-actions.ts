'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { clearSession } from '@/lib/session';
import type { ActionResult } from '../../actions';
import type { AssertionOptionsJSON, RegistrationOptionsJSON } from '@/lib/webauthn-client';

/**
 * Security settings, as Server Actions: password, second factors, passkeys, email, sessions.
 *
 * <h2>Step-up</h2>
 * Removing a factor, regenerating recovery codes, removing a passkey and changing the email address are
 * step-up protected on the server (15 minutes). Those actions return `code: 'STEP_UP_REQUIRED'` untouched,
 * and the client component asks for a factor with {@link stepUpWithCode} or the passkey pair, then retries.
 * Nothing here decides locally whether a step-up is needed — the server's window is the only truth, and a
 * client-side guess would be wrong the moment it lapsed.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

const PATH = '/settings/security';

// ------------------------------------------------------------------ password

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<ActionResult & { otherSessionsEnded?: number }> {
  if (!currentPassword || !newPassword) {
    return { ok: false, error: 'Enter your current password and a new one.' };
  }
  const unconfirmed =
    'Could not confirm your password change. Check that you can sign in before trying again.';
  try {
    let completeJson = false;
    const result = await api<{ otherSessionsEnded?: unknown } | null>(
      '/api/v1/auth/password/change',
      {
        method: 'POST',
        body: { currentPassword, newPassword },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        onHeaders: (headers) => {
          completeJson =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
      },
    );
    const otherSessionsEnded = result?.otherSessionsEnded;
    if (
      !completeJson ||
      typeof otherSessionsEnded !== 'number' ||
      !Number.isInteger(otherSessionsEnded) ||
      otherSessionsEnded < 0 ||
      otherSessionsEnded > 2_147_483_647
    ) {
      return { ok: false, error: unconfirmed };
    }
    revalidatePath(PATH);
    return { ok: true, otherSessionsEnded };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return failure(error, unconfirmed);
    }
    return { ok: false, error: unconfirmed };
  }
}

// ------------------------------------------------------------------ step-up

/** Re-asserts an authenticator or recovery code for this session. */
export async function stepUpWithCode(code: string): Promise<ActionResult> {
  const cleaned = code.replace(/\s/g, '');
  if (cleaned.length < 6) {
    return { ok: false, error: 'Enter the code from your authenticator app, or a recovery code.' };
  }
  try {
    await api<unknown>('/api/v1/auth/step-up', { method: 'POST', body: { code: cleaned } });
    return { ok: true };
  } catch (error) {
    return failure(error, 'That code could not be checked.');
  }
}

export async function beginPasskeyStepUp(): Promise<
  ActionResult & { options?: AssertionOptionsJSON }
> {
  try {
    const options = await api<AssertionOptionsJSON>('/api/v1/auth/webauthn/step-up/options', {
      method: 'POST',
    });
    return { ok: true, options };
  } catch (error) {
    return failure(error, 'We could not start the passkey check.');
  }
}

export async function finishPasskeyStepUp(response: string): Promise<ActionResult> {
  try {
    await api<unknown>('/api/v1/auth/webauthn/step-up', { method: 'POST', body: { response } });
    return { ok: true };
  } catch (error) {
    return failure(error, 'Your passkey could not be verified.');
  }
}

// ------------------------------------------------------------------ authenticator app

export interface TotpEnrolment {
  secret: string;
  provisioningUri: string;
  issuer: string;
}

/**
 * Starts enrolment. The seed is shown once, to this user, and is inert until confirmed — an abandoned
 * enrolment cannot lock anybody out.
 */
export async function beginTotp(): Promise<ActionResult & { enrolment?: TotpEnrolment }> {
  try {
    const enrolment = await api<TotpEnrolment>('/api/v1/auth/mfa/totp', { method: 'POST' });
    return { ok: true, enrolment };
  } catch (error) {
    return failure(error, 'We could not start setting up your authenticator app.');
  }
}

async function requestRecoveryCodes(
  path: '/api/v1/auth/mfa/totp/confirm' | '/api/v1/auth/mfa/recovery-codes',
  body?: { code: string },
): Promise<string[] | null> {
  let completeJson = false;
  const result = await api<{ codes?: unknown; shownOnce?: unknown } | null>(path, {
    method: 'POST',
    ...(body ? { body } : {}),
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    onHeaders: (headers) => {
      completeJson =
        !headers.has('content-range') &&
        headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
    },
  });
  if (!completeJson || result?.shownOnce !== true || !Array.isArray(result.codes)) return null;
  const codes: unknown[] = result.codes;
  // Match the native one-time response and code alphabet. Never present an incomplete set.
  const codeFormat =
    /^(?:[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-){2}[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/;
  if (
    codes.length !== 10 ||
    !codes.every(
      (code): code is string =>
        typeof code === 'string' && code.length === 14 && codeFormat.test(code),
    ) ||
    new Set(codes).size !== codes.length
  ) {
    return null;
  }
  return codes;
}

/** Confirms enrolment with the first code, and returns the recovery codes — shown once, never again. */
export async function confirmTotp(code: string): Promise<ActionResult & { codes?: string[] }> {
  const cleaned = code.replace(/\s/g, '');
  if (!/^\d{6,8}$/.test(cleaned)) {
    return { ok: false, error: 'Enter the six-digit code your authenticator app shows.' };
  }
  try {
    const codes = await requestRecoveryCodes('/api/v1/auth/mfa/totp/confirm', { code: cleaned });
    if (codes) {
      revalidatePath(PATH);
      return { ok: true, codes };
    }
  } catch (error) {
    // The native handler rejects this exact code before recording enrolment. Other responses
    // don't establish that the write did not happen, so don't label them "incorrect code."
    if (error instanceof ApiError && error.status === 401 && error.code === 'OTP_INVALID') {
      return failure(error, 'That code did not match.');
    }
  }
  return {
    ok: false,
    error: 'Could not confirm authenticator setup. Reload to check whether it is on.',
    code: 'TOTP_CONFIRM_UNCONFIRMED',
  };
}

export async function removeTotp(): Promise<ActionResult> {
  const unconfirmed =
    'Could not confirm your authenticator change. Reload this page before trying again.';
  try {
    let complete = false;
    await api<void>('/api/v1/auth/mfa/totp', {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete = !headers.has('content-range');
      },
    });
    if (!complete) return { ok: false, error: unconfirmed };
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return failure(error, unconfirmed);
    }
    return { ok: false, error: unconfirmed };
  }
}

export async function regenerateRecoveryCodes(): Promise<ActionResult & { codes?: string[] }> {
  const unconfirmed =
    'Could not confirm your new recovery codes. Previous codes may no longer work.';
  try {
    const codes = await requestRecoveryCodes('/api/v1/auth/mfa/recovery-codes');
    if (!codes) return { ok: false, error: unconfirmed };
    revalidatePath(PATH);
    return { ok: true, codes };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return failure(error, unconfirmed);
    }
    return { ok: false, error: unconfirmed };
  }
}

// ------------------------------------------------------------------ passkeys

export async function beginPasskeyEnrolment(): Promise<
  ActionResult & { options?: RegistrationOptionsJSON }
> {
  try {
    const options = await api<RegistrationOptionsJSON>(
      '/api/v1/auth/webauthn/registration/options',
      { method: 'POST' },
    );
    return { ok: true, options };
  } catch (error) {
    return failure(error, 'We could not start adding a passkey.');
  }
}

export async function finishPasskeyEnrolment(
  response: string,
  label: string,
): Promise<ActionResult> {
  try {
    await api<unknown>('/api/v1/auth/webauthn/registration', {
      method: 'POST',
      body: { response, label: label.trim().slice(0, 120) || undefined },
    });
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    return failure(error, 'That passkey could not be saved.');
  }
}

export async function removePasskey(credentialId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/auth/webauthn/credentials/${encodeURIComponent(credentialId)}`, {
      method: 'DELETE',
    });
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    return failure(error, 'We could not remove that passkey.');
  }
}

// ------------------------------------------------------------------ email

/**
 * Starts an email change. The response is identical whether or not the address is available — that is the
 * server's anti-enumeration rule — so the caller shows the server's own `notice` and nothing else.
 */
export async function requestEmailChange(
  newEmail: string,
): Promise<ActionResult & { changeId?: string; notice?: string }> {
  const email = newEmail.trim();
  if (!email.includes('@')) {
    return { ok: false, error: 'Enter the new email address.' };
  }
  try {
    const result = await api<{ changeId: string; notice: string }>('/api/v1/auth/contact/email', {
      method: 'POST',
      body: { newEmail: email },
    });
    return { ok: true, changeId: result.changeId, notice: result.notice };
  } catch (error) {
    return failure(error, 'We could not start changing your email.');
  }
}

export async function confirmEmailChange(
  changeId: string,
  newEmail: string,
  code: string,
): Promise<ActionResult & { otherSessionsEnded?: number }> {
  try {
    const result = await api<{ otherSessionsEnded: number }>(
      `/api/v1/auth/contact/email/${encodeURIComponent(changeId)}/confirm`,
      { method: 'POST', body: { newEmail: newEmail.trim(), code: code.replace(/\s/g, '') } },
    );
    revalidatePath(PATH);
    return { ok: true, otherSessionsEnded: result.otherSessionsEnded };
  } catch (error) {
    return failure(error, 'That code did not work.');
  }
}

// ------------------------------------------------------------------ phone

/**
 * A field-level message when the server sent one (a wrong password, a number without its country code), and
 * the envelope's message otherwise.
 */
/** An empty password field is "not supplied", which the server treats differently from a wrong one. */
function blankToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

function phoneFailure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    const message =
      error.fieldMessage('currentPassword') ?? error.fieldMessage('phone') ?? error.message;
    return { ok: false, error: message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/**
 * Starts adding or replacing the number. The notice is the same whether or not the number is free, so the
 * caller shows the server's own text. `currentPassword` is only needed for an account with no second factor;
 * with one, the server asks for a step-up instead and this returns `STEP_UP_REQUIRED` for `useStepUp`.
 */
export async function requestPhone(
  phone: string,
  currentPassword: string | undefined,
): Promise<ActionResult & { changeId?: string | null; notice?: string }> {
  if (!phone.trim()) {
    return { ok: false, error: 'Enter the full number with the country code.' };
  }
  try {
    const result = await api<{ changeId: string | null; notice: string }>(
      '/api/v1/auth/contact/phone',
      {
        method: 'POST',
        body: { phone: phone.trim(), currentPassword: blankToUndefined(currentPassword) },
      },
    );
    return { ok: true, changeId: result.changeId, notice: result.notice };
  } catch (error) {
    return phoneFailure(error, 'We could not send a code to that number.');
  }
}

export async function confirmPhone(
  changeId: string | null,
  phone: string,
  code: string,
  currentPassword: string | undefined,
): Promise<ActionResult & { otherSessionsEnded?: number; maskedNumber?: string }> {
  try {
    const result = await api<{ otherSessionsEnded: number }>('/api/v1/auth/contact/phone/confirm', {
      method: 'POST',
      body: {
        changeId: changeId ?? undefined,
        phone: phone.trim(),
        code: code.replace(/\s/g, ''),
        currentPassword: blankToUndefined(currentPassword),
      },
    });
    // Only the server's own authenticated, post-confirmation masked display value may reconcile
    // a stale security panel. Never return or re-mask data from the submitted form.
    const status = await api<{ available: boolean; number?: string | null }>(
      '/api/v1/auth/contact/phone',
      { cache: 'no-store', noRetry: true, signal: AbortSignal.timeout(2000) },
    ).catch(() => null);
    const maskedNumber =
      status?.available === true &&
      typeof status.number === 'string' &&
      /^\+[1-9]\d•{1,9}\d{4}$/u.test(status.number)
        ? status.number
        : undefined;
    revalidatePath(PATH);
    return {
      ok: true,
      otherSessionsEnded: result.otherSessionsEnded,
      ...(maskedNumber ? { maskedNumber } : {}),
    };
  } catch (error) {
    return phoneFailure(error, 'That code did not work.');
  }
}

export async function removePhone(currentPassword: string | undefined): Promise<ActionResult> {
  try {
    await api<void>('/api/v1/auth/contact/phone/remove', {
      method: 'POST',
      body: { currentPassword: blankToUndefined(currentPassword) },
    });
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    return phoneFailure(error, 'We could not remove your number.');
  }
}

// ------------------------------------------------------------------ connected accounts

/**
 * Starts connecting Google or Apple. The owner is confirmed now (password, or a step-up for an account with a
 * second factor) because nothing can be asked once the browser is at the provider. Returns the provider URL; the
 * attempt secrets go into an httpOnly cookie that the callback reads.
 */
export async function beginConnect(
  provider: 'google' | 'apple',
  currentPassword: string | undefined,
): Promise<ActionResult & { url?: string }> {
  const { headers } = await import('next/headers');
  const { newAttemptSecrets, redirectUri, saveAttempt, webOrigin } = await import('@/lib/oauth');
  const requestHeaders = await headers();
  const host =
    requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? 'localhost:3000';
  const proto = requestHeaders.get('x-forwarded-proto') ?? 'http';
  const origin = webOrigin(`${proto}://${host}`);
  const secrets = newAttemptSecrets();
  try {
    const authorization = await api<{ authorizationUrl: string; nonce: string }>(
      `/api/v1/auth/oauth/${provider}/link/authorize`,
      {
        method: 'POST',
        body: {
          redirectUri: redirectUri(origin, provider),
          state: secrets.state,
          codeChallenge: secrets.challenge,
          currentPassword: blankToUndefined(currentPassword),
        },
      },
    );
    await saveAttempt({
      provider,
      intent: 'link',
      state: secrets.state,
      verifier: secrets.verifier,
      nonce: authorization.nonce,
    });
    return { ok: true, url: authorization.authorizationUrl };
  } catch (error) {
    return phoneFailure(error, 'We could not start connecting that account.');
  }
}

export async function disconnect(
  provider: 'google' | 'apple',
  currentPassword: string | undefined,
): Promise<ActionResult> {
  const unconfirmed = { ok: false, code: 'UNLINK_UNCONFIRMED' } as const;
  if (provider !== 'google' && provider !== 'apple') return unconfirmed;
  try {
    await api<void>(`/api/v1/auth/oauth/${provider}/unlink`, {
      method: 'POST',
      body: { currentPassword: blankToUndefined(currentPassword) },
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    // Exact native no-content receipt. The panel applies its scoped confirmed projection;
    // later ordinary reads are no-store, so no competing Flight invalidation is required.
    return { ok: true };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    )
      return phoneFailure(error, 'We could not disconnect that account.');
    return unconfirmed;
  }
}

// ------------------------------------------------------------------ sessions

const UNCONFIRMED_SESSION_REVOCATION =
  'Could not confirm sign-out. Reload the device list before trying again.';

export async function revokeSession(sessionId: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
    });
    revalidatePath(`${PATH}/sessions`);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: UNCONFIRMED_SESSION_REVOCATION };
  }
}

type RevokeOthersResult =
  | { ok: true; sessionsEnded: number }
  | {
      ok: false;
      error?: string;
      code?: string;
    };

export async function revokeOtherSessions(): Promise<RevokeOthersResult> {
  try {
    const result = await api<{ sessionsEnded?: unknown } | null>(
      '/api/v1/auth/sessions/revoke-others',
      { method: 'POST', expectedStatus: 200, noRetry: true },
    );
    const count = result?.sessionsEnded;
    if (
      typeof count !== 'number' ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > 2_147_483_647
    ) {
      return { ok: false, error: UNCONFIRMED_SESSION_REVOCATION };
    }
    revalidatePath(`${PATH}/sessions`);
    return { ok: true, sessionsEnded: count };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: UNCONFIRMED_SESSION_REVOCATION };
  }
}

/** Signing out this browser from the sessions list is a sign-out, not a revocation of a row. */
export async function signOutHere(): Promise<void> {
  try {
    await api<void>('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Cleared locally regardless, as in the header's sign-out.
  }
  await clearSession();
  redirect('/login');
}
