'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ActionResult } from '../actions';

/**
 * Clears the caller's own search history.
 *
 * A dedicated endpoint on the server (`DELETE /api/v1/search/recent`) rather than a side effect of
 * account deletion, because erasing a search history must not require erasing everything else.
 */
export async function clearSearchHistory(): Promise<ActionResult> {
  try {
    await api<void>('/api/v1/search/recent', { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not clear your history.' };
  }

  revalidatePath('/search');
  return { ok: true };
}
