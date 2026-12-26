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
import { isConnected } from './security-read';
import { readLinkAuthorization } from '@/lib/oauth-link-receipts';
import { verifySessionSelection } from './sessions/session-scope';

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
    // Return the one-time codes without competing Flight invalidation. The user must
    // acknowledge them before a fresh document reads their current authenticator state.
    if (codes) return { ok: true, codes };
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
    // The one-time receipt must remain visible until the user's explicit acknowledgement.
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
  userId: string,
  binding: string,
  provider: 'google' | 'apple',
  currentPassword: string | undefined,
): Promise<ActionResult & { url?: string }> {
  const unconfirmed = { ok: false, code: 'LINK_BEGIN_UNCONFIRMED' } as const;
  if (provider !== 'google' && provider !== 'apple') return unconfirmed;
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
  const { headers } = await import('next/headers');
  const { newAttemptSecrets, redirectUri, saveAttempt, webOrigin } = await import('@/lib/oauth');
  const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
  try {
    const status = await api<unknown>('/api/v1/auth/oauth', { ...exact, boundedJsonBytes: 65536 });
    if (
      !isConnected(status) ||
      !status.providers.includes(provider.toUpperCase()) ||
      status.connected.some((row) => row.provider === provider.toUpperCase())
    )
      return { ok: false, code: 'LINK_STATE_CHANGED' };
    const requestHeaders = await headers();
    const host =
      requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? 'localhost:3000';
    const proto = requestHeaders.get('x-forwarded-proto') ?? 'http';
    const origin = webOrigin(`${proto}://${host}`);
    const redirect = redirectUri(origin, provider);
    const secrets = newAttemptSecrets();
    let completeJson = false;
    const started = Date.now();
    const authorization = await api<unknown>(`/api/v1/auth/oauth/${provider}/link/authorize`, {
      ...exact,
      method: 'POST',
      body: {
        redirectUri: redirect,
        state: secrets.state,
        codeChallenge: secrets.challenge,
        currentPassword: blankToUndefined(currentPassword),
      },
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    const receipt = completeJson
      ? readLinkAuthorization(
          authorization,
          provider,
          redirect,
          secrets.state,
          secrets.challenge,
          started,
          Date.now(),
        )
      : null;
    if (!receipt) return unconfirmed;
    await saveAttempt({
      provider,
      intent: 'link',
      state: secrets.state,
      verifier: secrets.verifier,
      nonce: receipt.nonce,
      linkOwner: { userId, binding },
    });
    return { ok: true, url: receipt.authorizationUrl };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'UNKNOWN'
    )
      return phoneFailure(error, 'We could not start connecting that account.');
    return unconfirmed;
  }
}

/** The backend's conditional unlink version is its exact Instant, not a JS Date (which
 * would round away the stored microseconds). Validate the native shape without rewriting it. */
function exactLinkedAt(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}
async function readDisconnectStatus() {
  let whole = false;
  const status = await api<unknown>('/api/v1/auth/oauth', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders: (headers) => {
      const media = headers.get('content-type');
      whole =
        !headers.has('content-range') &&
        media !== null &&
        !media.includes(',') &&
        media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
    },
  });
  if (
    !whole ||
    !isConnected(status) ||
    new Set(status.connected.map((row) => row.provider.toLowerCase())).size !==
      status.connected.length ||
    !status.connected.every(
      (row) =>
        row.provider.trim() !== '' && row.provider.length <= 64 && exactLinkedAt(row.linkedAt),
    )
  )
    return null;
  return status;
}

export async function disconnect(
  userId: string,
  binding: string,
  provider: 'google' | 'apple',
  previousLink: string,
  currentPassword: string | undefined,
): Promise<ActionResult> {
  const unconfirmed = { ok: false, code: 'UNLINK_UNCONFIRMED' } as const;
  const changed = { ok: false, code: 'LINK_STATE_CHANGED' } as const;
  if (provider !== 'google' && provider !== 'apple') return unconfirmed;
  const scope = await verifyCurrentStepUpScope(userId, binding);
  if (!scope.ok) return scope;
  const status = await readDisconnectStatus().catch(() => null);
  const row = status?.connected.find((row) => row.provider.toLowerCase() === provider);
  const identity = (value: { linkedAt: string; email?: string | null }) =>
    JSON.stringify([provider, value.linkedAt, value.email ?? null]);
  if (!row || identity(row) !== previousLink) return changed;
  let complete = false;
  try {
    await api<void>(`/api/v1/auth/oauth/${provider}/unlink`, {
      method: 'POST',
      body: { currentPassword: blankToUndefined(currentPassword), expectedLinkedAt: row.linkedAt },
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete = !headers.has('content-range');
      },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      // Native 409 also covers the legitimate last-sign-in-method refusal. Re-read only;
      // never silently resubmit or disconnect a newly linked account.
      const fresh = await readDisconnectStatus().catch(() => null);
      const current = fresh?.connected.find((row) => row.provider.toLowerCase() === provider);
      if (!current || identity(current) !== previousLink) return changed;
    }
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'UNKNOWN'
    )
      return phoneFailure(error, 'We could not disconnect that account.');
    return unconfirmed;
  }
  if (!complete) return unconfirmed;
  // Even a valid unlink 204 must not make a concurrently re-linked provider disappear in
  // the UI. A failed read is not an empty list, and must never trigger another POST.
  const after = await readDisconnectStatus().catch(() => null);
  if (!after || after.connected.some((row) => row.provider.toLowerCase() === provider))
    return unconfirmed;
  return { ok: true };
}

// ------------------------------------------------------------------ sessions

const UNCONFIRMED_SESSION_REVOCATION =
  'Could not confirm sign-out. Reload the device list before trying again.';

export async function revokeSession(
  userId: string,
  binding: string,
  sessionId: string,
): Promise<ActionResult> {
  const uncertain = {
    ok: false,
    code: 'SESSION_REVOCATION_UNCONFIRMED',
    error: UNCONFIRMED_SESSION_REVOCATION,
  } as const;
  if (
    typeof sessionId !== 'string' ||
    !emailUuid.test(sessionId) ||
    !(await verifySessionSelection(userId, binding, sessionId))
  )
    return { ok: false, code: 'SESSION_SELECTION_STALE' };
  try {
    let complete = false;
    await api<void>(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete = !headers.has('content-range');
      },
    });
    if (!complete) return uncertain;
    revalidatePath(`${PATH}/sessions`);
    return { ok: true };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'UNKNOWN'
    ) {
      return { ok: false, error: error.message, code: error.code };
    }
    return uncertain;
  }
}

type RevokeOthersResult =
  | { ok: true; sessionsEnded: number }
  | {
      ok: false;
      error?: string;
      code?: string;
    };

export async function revokeOtherSessions(
  userId: string,
  binding: string,
): Promise<RevokeOthersResult> {
  const uncertain = {
    ok: false,
    code: 'SESSION_REVOCATION_UNCONFIRMED',
    error: UNCONFIRMED_SESSION_REVOCATION,
  } as const;
  if (!(await verifySessionSelection(userId, binding)))
    return { ok: false, code: 'SESSION_SELECTION_STALE' };
  try {
    let complete = false;
    const result = await api<{ sessionsEnded?: unknown } | null>(
      '/api/v1/auth/sessions/revoke-others',
      {
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        onHeaders: (headers) => {
          complete =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
      },
    );
    const count = result?.sessionsEnded;
    if (
      !complete ||
      typeof count !== 'number' ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > 2_147_483_647
    )
      return uncertain;
    revalidatePath(`${PATH}/sessions`);
    return { ok: true, sessionsEnded: count };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'UNKNOWN'
    ) {
      return { ok: false, error: error.message, code: error.code };
    }
    return uncertain;
  }
}

/** Signing out this browser from the sessions list is a sign-out, not a revocation of a row. */
export async function signOutHere(userId: string, binding: string): Promise<void> {
  // A stale tab must not clear the replacement session. Genuine local sign-out remains available even if the API is down.
  if (
    typeof userId !== 'string' ||
    typeof binding !== 'string' ||
    !bindingShape.test(binding) ||
    (await currentPasskeyBinding(userId)) !== binding
  )
    redirect('/settings/security/sessions');
  try {
    await api<void>('/api/v1/auth/logout', {
      method: 'POST',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
  } catch {
    // Cleared locally regardless, as in the header's sign-out.
  }
  await clearSession();
  redirect('/login');
}
