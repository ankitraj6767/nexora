'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ExportDownload, ExportRequestResponse } from '@/lib/types';
import { clearSession } from '@/lib/session';
import type { ActionResult } from '../../actions';

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/** Queues a data export. Returns `created: false` when one was already queued. */
export async function requestExport(): Promise<ActionResult & { alreadyQueued?: boolean }> {
  try {
    const response = await api<ExportRequestResponse>('/api/v1/users/me/export', {
      method: 'POST',
    });
    revalidatePath('/settings/account');
    return { ok: true, alreadyQueued: !response.created };
  } catch (error) {
    return failure(error, 'We could not start your export.');
  }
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
  requestId: string,
  password: string,
  part = 1,
): Promise<
  ActionResult & {
    url?: string;
    archiveExpiresAt?: string;
    manifestSha256?: string;
    part?: number;
    partCount?: number;
    partBytes?: number | null;
  }
> {
  if (password === '') {
    return { ok: false, error: 'Enter your password to confirm.' };
  }
  // 1-based. Each part is its own capability and its own password check, server-side.
  if (!Number.isInteger(part) || part < 1 || part > 10_000) {
    return { ok: false, error: 'We could not prepare that part.' };
  }

  try {
    const download = await api<ExportDownload>(
      `/api/v1/users/me/export/${requestId}/download?part=${part}`,
      { method: 'POST', body: { password } },
    );
    return {
      ok: true,
      url: download.url,
      archiveExpiresAt: download.archiveExpiresAt,
      manifestSha256: download.manifestSha256,
      part: download.part,
      partCount: download.partCount,
      partBytes: download.partBytes ?? null,
    };
  } catch (error) {
    return failure(error, 'We could not prepare your download.');
  }
}

/**
 * Deactivates the account.
 *
 * The server revokes every session, including the one making this call, so the local cookies are cleared
 * afterwards. Leaving them would put the browser in a state where it holds tokens the server has already
 * invalidated — every subsequent request 401s and the user cannot tell why.
 */
export async function deactivateAccount(reason: string): Promise<ActionResult> {
  try {
    await api<unknown>('/api/v1/users/me/deactivate', {
      method: 'POST',
      body: { ...(reason.trim() !== '' ? { reason: reason.trim() } : {}) },
    });
  } catch (error) {
    return failure(error, 'We could not deactivate your account.');
  }

  await clearSession();
  return { ok: true };
}

/**
 * Schedules deletion. Requires the current password.
 *
 * Deactivates immediately server-side and revokes sessions, so the local session is cleared for the same
 * reason as deactivation. The grace period remains — cancelling requires signing back in, which is
 * possible because `cancelDeletion` carries an explicit carve-out for the `DELETION_PENDING` state that
 * would otherwise refuse every write.
 */
export async function deleteAccount(password: string, reason: string): Promise<ActionResult> {
  if (password === '') {
    return { ok: false, error: 'Enter your password to confirm.' };
  }

  try {
    await api<unknown>('/api/v1/users/me/deletion', {
      method: 'POST',
      body: {
        password,
        ...(reason.trim() !== '' ? { reason: reason.trim() } : {}),
      },
    });
  } catch (error) {
    return failure(error, 'We could not schedule deletion.');
  }

  await clearSession();
  return { ok: true };
}

/** Calls off a scheduled deletion. Takes no password: the worst outcome is that an account survives. */
export async function cancelDeletion(): Promise<ActionResult> {
  try {
    await api<void>('/api/v1/users/me/deletion', { method: 'DELETE' });
  } catch (error) {
    return failure(error, 'We could not cancel the deletion.');
  }

  revalidatePath('/settings/account');
  return { ok: true };
}
