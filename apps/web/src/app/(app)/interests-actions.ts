'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { MyInterests } from '@/lib/types';
import type { ActionResult } from './actions';

/**
 * Replaces the caller's interests with exactly `keys` — `PUT /api/v1/users/me/interests`.
 *
 * A replacement rather than add/remove, because the picker holds the whole selection: two saves racing each
 * other converge on the last one sent. An empty list clears. An unknown key refuses the whole request, and the
 * server's cap (`maxInterests`) is enforced there as well as by the picker.
 */
export async function saveInterests(
  keys: string[],
): Promise<ActionResult & { interests?: MyInterests }> {
  const clean = [...new Set(keys.map((key) => key.trim()).filter((key) => key !== ''))]
    .filter((key) => key.length <= 48)
    .slice(0, 60);
  try {
    const interests = await api<MyInterests>('/api/v1/users/me/interests', {
      method: 'PUT',
      body: { keys: clean },
    });
    revalidatePath('/settings/interests');
    return { ok: true, interests };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not save your interests.' };
  }
}
