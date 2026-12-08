'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../../actions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UNCONFIRMED =
  'Could not confirm that your appeal was filed. Check Account Standing before trying again.';

function isDeadline(value: unknown): value is string {
  if (typeof value !== 'string' || !UTC_INSTANT.test(value)) return false;
  const time = Date.parse(value);
  // Preserve server precision, but reject impossible dates that the JS parser normalizes.
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

/**
 * Files an appeal against a decision about the caller's own account or content.
 *
 * The decision id comes from the account-status notice, which is the only piece of a decision a user is given.
 * The server checks it belongs to the caller and is appealable; this action does not guess either.
 */
export async function fileAppeal(
  decisionId: string,
  statement: string,
  structuredReason?: string,
): Promise<ActionResult & { slaDeadline?: string }> {
  try {
    let completeJson = false;
    const filed = await api<{ appealId?: unknown; slaDeadline?: unknown } | null>(
      '/api/v1/appeals',
      {
        method: 'POST',
        expectedStatus: 201,
        noRetry: true,
        rejectRedirect: true,
        onHeaders: (headers) => {
          completeJson =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
        body: {
          decisionId,
          ...(statement.trim() !== '' ? { statement: statement.trim().slice(0, 2000) } : {}),
          ...(structuredReason ? { structuredReason } : {}),
        },
      },
    );
    if (
      !completeJson ||
      typeof filed?.appealId !== 'string' ||
      !UUID.test(filed.appealId) ||
      !isDeadline(filed.slaDeadline)
    ) {
      return { ok: false, error: UNCONFIRMED };
    }
    revalidatePath('/settings/standing');
    return { ok: true, slaDeadline: filed.slaDeadline };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: UNCONFIRMED };
  }
}
