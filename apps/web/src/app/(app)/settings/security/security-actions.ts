'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { clearSession } from '@/lib/session';
import type { ActionResult } from '../../actions';
import { currentPasskeyBinding } from './passkey-session';
import { emailUuid, matchesEmailOwner } from './email-receipts';
import { bindingShape } from './passkey-receipts';
import { readTotpEnrolment, type TotpEnrolment } from './totp-receipt';
import { verifyCurrentStepUpScope } from './step-up-actions';

/**
 * Security settings, as Server Actions: password, second factors, passkeys, email, sessions.
 *
 * <h2>Step-up</h2>
 * Removing a factor, regenerating recovery codes, removing a passkey and changing the email address are
 * step-up protected on the server (15 minutes). Those actions return the explicit 403 `STEP_UP_REQUIRED` gate,
 * and the client component asks for a factor with the dedicated step-up actions, then retries only after a verified fresh proof.
 * Nothing here decides locally whether a step-up is needed — the server's window is the only truth, and a
 * client-side guess would be wrong the moment it lapsed.
 */

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return {
      ok: false,
      error: error.message,
      code: error.code === 'STEP_UP_REQUIRED' && error.status !== 403 ? 'UNCONFIRMED' : error.code,
    };
  }
  return { ok: false, error: fallback };
}

const PATH = '/settings/security';

// ------------------------------------------------------------------ password

export async function changePassword(
  userId: string,
  binding: string,
  currentPassword: string,
  newPassword: string,
): Promise<ActionResult & { otherSessionsEnded?: number }> {
  if (
    typeof currentPassword !== 'string' ||
    typeof newPassword !== 'string' ||
    !currentPassword ||
    !newPassword
  ) {
    return { ok: false, error: 'Enter your current password and a new one.' };
  }
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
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
      return { ok: false, error: unconfirmed, code: 'PASSWORD_CHANGE_UNCONFIRMED' };
    }
    revalidatePath(PATH);
    return { ok: true, otherSessionsEnded };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return failure(error, unconfirmed);
    }
    return { ok: false, error: unconfirmed, code: 'PASSWORD_CHANGE_UNCONFIRMED' };
  }
}

// ------------------------------------------------------------------ authenticator app

/** A seed may be displayed only for the current account and session, on an exact JSON receipt. */
export async function beginTotp(
  userId: string,
  binding: string,
): Promise<ActionResult & { enrolment?: TotpEnrolment }> {
  const stale = { ok: false, code: 'TOTP_OWNER_STALE' } as const;
  const uncertain = { ok: false, code: 'TOTP_BEGIN_UNCONFIRMED' } as const;
  try {
    if (
      typeof userId !== 'string' ||
      !emailUuid.test(userId) ||
      typeof binding !== 'string' ||
      !bindingShape.test(binding) ||
      (await currentPasskeyBinding(userId)) !== binding
    )
      return stale;
    const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
    const profile = await api<unknown>('/api/v1/users/me', { ...exact, boundedJsonBytes: 65536 });
    if (
      !matchesEmailOwner(profile, userId) ||
      !profile ||
      typeof profile !== 'object' ||
      !('handle' in profile) ||
      typeof profile.handle !== 'string' ||
      !/^[a-z0-9._]{3,24}$/.test(profile.handle)
    )
      return stale;
    let completeJson = false;
    const response = await api<unknown>('/api/v1/auth/mfa/totp', {
      ...exact,
      method: 'POST',
      boundedJsonBytes: 8192,
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    const enrolment = completeJson ? readTotpEnrolment(response, profile.handle) : null;
    return enrolment ? { ok: true, enrolment } : uncertain;
  } catch {
    // A lost seed response may already have replaced the pending secret. Never replay it.
    return uncertain;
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
export async function confirmTotp(
  userId: string,
  binding: string,
  code: string,
): Promise<ActionResult & { codes?: string[] }> {
  const cleaned = typeof code === 'string' ? code.replace(/\s/g, '') : '';
  if (!/^\d{6,8}$/.test(cleaned)) {
    return { ok: false, error: 'Enter the six-digit code your authenticator app shows.' };
  }
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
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

export async function removeTotp(userId: string, binding: string): Promise<ActionResult> {
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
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
    if (!complete) return { ok: false, error: unconfirmed, code: 'TOTP_MUTATION_UNCONFIRMED' };
    revalidatePath(PATH);
    return { ok: true };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return failure(error, unconfirmed);
    }
    return { ok: false, error: unconfirmed, code: 'TOTP_MUTATION_UNCONFIRMED' };
  }
}

export async function regenerateRecoveryCodes(
  userId: string,
  binding: string,
): Promise<ActionResult & { codes?: string[] }> {
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
  const unconfirmed =
    'Could not confirm your new recovery codes. Previous codes may no longer work.';
  try {
    const codes = await requestRecoveryCodes('/api/v1/auth/mfa/recovery-codes');
    if (!codes) return { ok: false, error: unconfirmed, code: 'TOTP_MUTATION_UNCONFIRMED' };
    revalidatePath(PATH);
    return { ok: true, codes };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return failure(error, unconfirmed);
    }
    return { ok: false, error: unconfirmed, code: 'TOTP_MUTATION_UNCONFIRMED' };
  }
}

/** An empty password field is "not supplied", which the server treats differently from a wrong one. */
function blankToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

function phoneFailure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    const message =
      error.fieldMessage('currentPassword') ?? error.fieldMessage('phone') ?? error.message;
    return {
      ok: false,
      error: message,
      code: error.code === 'STEP_UP_REQUIRED' && error.status !== 403 ? 'UNCONFIRMED' : error.code,
    };
  }
  return { ok: false, error: fallback };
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
