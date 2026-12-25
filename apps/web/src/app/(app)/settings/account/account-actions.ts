'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { clearSession } from '@/lib/session';
import type { ActionResult } from '../../actions';
import { currentPasskeyBinding } from '../security/passkey-session';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { loadDeletionStatus } from './deletion-status';
import { isArchiveUrl } from './export-url';

const requestUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const downloadFailed = 'We could not prepare your download.';

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/** `true` means the request may have committed, so the UI must read status before offering another POST. */
type ExportRequestResult =
  | { ok: true; alreadyQueued: boolean }
  | { ok: false; unconfirmed: true }
  | { ok: false; error: string; code?: string };

/** Queues a data export. Only a canonical accepted receipt confirms the result. */
export async function requestExport(userId: string, binding: string): Promise<ExportRequestResult> {
  if (!(await verifyCurrentStepUpScope(userId, binding)).ok)
    return { ok: false, unconfirmed: true };
  let response: unknown;
  let complete = false;
  try {
    response = await api<unknown>('/api/v1/users/me/export', {
      method: 'POST',
      expectedStatus: 202,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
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
    return { ok: false, unconfirmed: true };
  }

  if (
    !complete ||
    !response ||
    typeof response !== 'object' ||
    !('requestId' in response) ||
    typeof response.requestId !== 'string' ||
    !requestUuid.test(response.requestId) ||
    !('created' in response) ||
    typeof response.created !== 'boolean' ||
    !('status' in response) ||
    !(
      response.status === 'RECEIVED' ||
      (!response.created && (response.status === 'VERIFIED' || response.status === 'IN_PROGRESS'))
    )
  ) {
    return { ok: false, unconfirmed: true };
  }

  try {
    revalidatePath('/settings/account');
  } catch {
    return { ok: false, unconfirmed: true };
  }
  return { ok: true, alreadyQueued: !response.created };
}

/**
 * Mints a short-lived download link for a finished export.
 *
 * <h2>The URL is returned to the browser and never stored</h2>
 * It is a bearer capability for a complete copy of the account, valid for minutes. So it is handed
 * straight back for an immediate navigation and is not written into a cookie, a cache or a revalidated
 * page. `revalidatePath` is deliberately **not** called here: re-rendering the page would put the URL
 * into a server-rendered payload, which is exactly where it must not appear.
 *
 * A password is required rather than a step-up, matching the server. The privacy model asks for a
 * stepped-up session, but step-up needs a second factor and an ordinary account may have none — so
 * requiring it would refuse most people with an error telling them to do something impossible.
 */
export async function downloadExport(
  userId: string,
  binding: string,
  requestId: string,
  password: string,
  part: number,
  expectedPartCount: number,
): Promise<
  ActionResult & {
    url?: string;
    urlExpiresAt?: string;
    archiveExpiresAt?: string;
    manifestSha256?: string;
    part?: number;
    partCount?: number;
    partBytes?: number | null;
  }
> {
  if (typeof password !== 'string' || password === '') {
    return { ok: false, error: 'Enter your password to confirm.' };
  }
  if (typeof requestId !== 'string' || !requestUuid.test(requestId) || password.length > 200) {
    return { ok: false, error: downloadFailed, code: 'EXPORT_DOWNLOAD_UNCONFIRMED' };
  }
  // 1-based. Each part is its own capability and its own password check, server-side.
  if (
    !Number.isInteger(part) ||
    part < 1 ||
    part > 10_000 ||
    !Number.isInteger(expectedPartCount) ||
    expectedPartCount < part ||
    expectedPartCount > 10000
  ) {
    return { ok: false, error: 'We could not prepare that part.' };
  }

  if (!(await verifyCurrentStepUpScope(userId, binding)).ok)
    return { ok: false, error: downloadFailed, code: 'EXPORT_DOWNLOAD_UNCONFIRMED' };
  try {
    const started = Date.now();
    let complete = false;
    const download = await api<unknown>(
      `/api/v1/users/me/export/${requestId}/download?part=${part}`,
      {
        method: 'POST',
        body: { password },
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
    const checkedAt = Date.now();
    if (
      !complete ||
      !download ||
      typeof download !== 'object' ||
      !('requestId' in download) ||
      typeof download.requestId !== 'string' ||
      download.requestId.toLowerCase() !== requestId.toLowerCase() ||
      !('part' in download) ||
      download.part !== part ||
      !('partCount' in download) ||
      typeof download.partCount !== 'number' ||
      !Number.isInteger(download.partCount) ||
      download.partCount !== expectedPartCount ||
      !('url' in download) ||
      !isArchiveUrl(download.url) ||
      !('urlExpiresAt' in download) ||
      !isUtcInstant(download.urlExpiresAt) ||
      Date.parse(download.urlExpiresAt) <= checkedAt ||
      Date.parse(download.urlExpiresAt) > started + 15 * 60000 + 30000 ||
      !('archiveExpiresAt' in download) ||
      !isUtcInstant(download.archiveExpiresAt) ||
      Date.parse(download.archiveExpiresAt) <= checkedAt
    ) {
      return { ok: false, error: downloadFailed, code: 'EXPORT_DOWNLOAD_UNCONFIRMED' };
    }

    const hash = 'manifestSha256' in download ? download.manifestSha256 : null;
    const size = 'partBytes' in download ? download.partBytes : null;
    if (
      (hash != null && (typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash))) ||
      (size != null && (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0))
    ) {
      return { ok: false, error: downloadFailed, code: 'EXPORT_DOWNLOAD_UNCONFIRMED' };
    }
    if ((await currentPasskeyBinding(userId)) !== binding)
      return { ok: false, error: downloadFailed, code: 'EXPORT_DOWNLOAD_UNCONFIRMED' };
    // Preserve exact signed URL bytes (no normalization or indirection).
    return {
      ok: true,
      url: download.url,
      urlExpiresAt: download.urlExpiresAt,
      archiveExpiresAt: download.archiveExpiresAt,
      manifestSha256: hash ?? undefined,
      part,
      partCount: download.partCount,
      partBytes: size ?? null,
    };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'UNKNOWN'
    ) {
      return failure(error, downloadFailed);
    }
    return { ok: false, error: downloadFailed, code: 'EXPORT_DOWNLOAD_UNCONFIRMED' };
  }
}

const lifecycleUnconfirmed =
  'Could not confirm your account change. Check your account status before trying again.';

function isUtcInstant(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
  ) {
    return false;
  }
  const seconds = value.slice(0, 19);
  const ms = Date.parse(seconds + 'Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === seconds;
}

function lifecycleFailure(error: unknown): ActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
  ) {
    return failure(error, lifecycleUnconfirmed);
  }
  return { ok: false, error: lifecycleUnconfirmed, code: 'LIFECYCLE_UNCONFIRMED' };
}

/**
 * Deactivates the account.
 *
 * The server revokes every session, including the one making this call, so the local cookies are cleared
 * afterwards. Leaving them would put the browser in a state where it holds tokens the server has already
 * invalidated — every subsequent request 401s and the user cannot tell why.
 */
export async function deactivateAccount(
  userId: string,
  binding: string,
  reason: string,
): Promise<ActionResult> {
  const uncertain = {
    ok: false,
    error: lifecycleUnconfirmed,
    code: 'LIFECYCLE_UNCONFIRMED',
  } as const;
  if (typeof reason !== 'string' || reason.length > 500)
    return { ok: false, code: 'VALIDATION_FAILED' };
  if (
    !(await verifyCurrentStepUpScope(userId, binding)).ok ||
    (await loadDeletionStatus()).kind !== 'none'
  )
    return { ok: false, code: 'LIFECYCLE_STATE_CHANGED' };
  try {
    let complete = false;
    const receipt = await api<{ signedOutEverywhere?: unknown; sessionsEnded?: unknown } | null>(
      '/api/v1/users/me/deactivate',
      {
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        body: { ...(reason.trim() !== '' ? { reason: reason.trim() } : {}) },
        onHeaders: (headers) => {
          complete =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
      },
    );
    const ended = receipt?.sessionsEnded;
    if (
      !complete ||
      receipt?.signedOutEverywhere !== true ||
      typeof ended !== 'number' ||
      !Number.isInteger(ended) ||
      ended < 0 ||
      ended > 2147483647
    )
      return uncertain;
    if ((await currentPasskeyBinding(userId)) !== binding) return uncertain;
    await clearSession();
    return { ok: true };
  } catch (error) {
    return lifecycleFailure(error);
  }
}

/**
 * Schedules deletion. Requires the current password.
 *
 * Deactivates immediately server-side and revokes sessions, so the local session is cleared for the same
 * reason as deactivation. The grace period remains — cancelling requires signing back in, which is
 * possible because `cancelDeletion` carries an explicit carve-out for the `DELETION_PENDING` state that
 * would otherwise refuse every write.
 */
export async function deleteAccount(
  userId: string,
  binding: string,
  password: string,
  reason: string,
): Promise<ActionResult> {
  const uncertain = {
    ok: false,
    error: lifecycleUnconfirmed,
    code: 'LIFECYCLE_UNCONFIRMED',
  } as const;
  if (typeof password !== 'string' || password === '')
    return { ok: false, error: 'Enter your password to confirm.' };
  if (password.length > 200 || typeof reason !== 'string' || reason.length > 500)
    return { ok: false, code: 'VALIDATION_FAILED' };
  if (
    !(await verifyCurrentStepUpScope(userId, binding)).ok ||
    (await loadDeletionStatus()).kind !== 'none'
  )
    return { ok: false, code: 'LIFECYCLE_STATE_CHANGED' };
  try {
    let complete = false;
    const receipt = await api<{
      requestId?: unknown;
      effectiveAt?: unknown;
      deactivatedNow?: unknown;
    } | null>('/api/v1/users/me/deletion', {
      method: 'POST',
      expectedStatus: 202,
      noRetry: true,
      rejectRedirect: true,
      body: { password, ...(reason.trim() !== '' ? { reason: reason.trim() } : {}) },
      onHeaders: (headers) => {
        complete =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    if (
      !complete ||
      receipt?.deactivatedNow !== true ||
      typeof receipt.requestId !== 'string' ||
      !requestUuid.test(receipt.requestId) ||
      !isUtcInstant(receipt.effectiveAt) ||
      Date.parse(receipt.effectiveAt) <= Date.now()
    )
      return uncertain;
    if ((await currentPasskeyBinding(userId)) !== binding) return uncertain;
    await clearSession();
    return { ok: true };
  } catch (error) {
    return lifecycleFailure(error);
  }
}

type CancelDeletionResult =
  | { ok: true }
  | { ok: false; unconfirmed: true }
  | { ok: false; error: string; code?: string };

function isNativeCancellationRefusal(error: unknown): error is ApiError {
  // RequestContextFilter/ProblemMapper give native refusals this correlation-ID shape.
  // It is structural evidence, not authorization or a credential.
  if (
    !(error instanceof ApiError) ||
    typeof error.requestId !== 'string' ||
    !/^[A-Za-z0-9_-]{8,64}$/.test(error.requestId)
  ) {
    return false;
  }
  switch (error.status) {
    // Both originate from the security layer before the controller executes.
    case 401:
      return error.code === 'UNAUTHENTICATED' || error.code === 'SESSION_REVOKED';
    case 403:
      return (
        error.code === 'FORBIDDEN' ||
        error.code === 'ACCOUNT_RESTRICTED' ||
        error.code === 'ACCOUNT_SUSPENDED' ||
        error.code === 'MFA_REQUIRED'
      );
    // The service's own request lookup and grace-window check precede the first write.
    case 404:
      return error.code === 'NOT_FOUND';
    case 410:
      return error.code === 'GONE';
    default:
      return false;
  }
}

/** Calls off a scheduled deletion. Takes no password: the worst outcome is that an account survives. */
export async function cancelDeletion(
  userId: string,
  binding: string,
  marker: string,
): Promise<CancelDeletionResult> {
  if (!(await verifyCurrentStepUpScope(userId, binding)).ok)
    return { ok: false, unconfirmed: true };
  const status = await loadDeletionStatus();
  if (status.kind !== 'open' || status.phase === 'IN_PROGRESS' || status.marker !== marker)
    return { ok: false, unconfirmed: true };
  try {
    let complete = false;
    await api<void>('/api/v1/users/me/deletion', {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete = !headers.has('content-range');
      },
    });
    if (!complete) return { ok: false, unconfirmed: true };
  } catch (error) {
    if (isNativeCancellationRefusal(error)) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, unconfirmed: true };
  }

  try {
    revalidatePath('/settings/account');
  } catch {
    // The native write was delivered, but the screen cannot rely on a refreshed receipt.
    return { ok: false, unconfirmed: true };
  }
  return { ok: true };
}
