'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../../actions';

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
    const filed = await api<{ appealId: string; slaDeadline?: string }>('/api/v1/appeals', {
      method: 'POST',
      body: {
        decisionId,
        ...(statement.trim() !== '' ? { statement: statement.trim().slice(0, 2000) } : {}),
        ...(structuredReason ? { structuredReason } : {}),
      },
    });
    revalidatePath('/settings/standing');
    return { ok: true, slaDeadline: filed.slaDeadline };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not send your appeal. Try again.' };
  }
}
