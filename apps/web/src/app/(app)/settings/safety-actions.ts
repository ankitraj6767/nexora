'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type {
  InteractionLimitView,
  InteractionSurface,
  MuteScope,
  MutedKeywordView,
} from '@/lib/types';
import type { ActionResult } from '../actions';

/**
 * The caller's own de-escalation settings: muted words (`/graph/muted-keywords`) and interaction limits
 * (`/users/me/interaction-limits`).
 *
 * Both are validated by the server, and its refusals are what the screens show. A failure carries the field's
 * own machine code where there is one (`TOO_MANY`, `TOO_LONG`, `OUT_OF_RANGE`, …) so the client can say it in
 * the reader's language, and the server's message as the fallback.
 */

function failure(error: unknown, field: string, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return {
      ok: false,
      error: error.fieldMessage(field) ?? error.message,
      code: error.fieldCode(field) ?? error.code,
    };
  }
  return { ok: false, error: fallback };
}

// ------------------------------------------------------------------ muted keywords

/**
 * Mutes a word, phrase or `#hashtag`. Re-muting an existing one replaces its scope and expiry.
 *
 * @param days absent for an open-ended mute; otherwise 1–3650
 */
export async function muteKeyword(
  keyword: string,
  scope: MuteScope,
  days?: number,
): Promise<ActionResult & { muted?: MutedKeywordView }> {
  if (keyword.trim() === '') {
    return { ok: false, code: 'REQUIRED' };
  }
  try {
    const muted = await api<MutedKeywordView>('/api/v1/graph/muted-keywords', {
      method: 'POST',
      body: { keyword: keyword.trim(), scope, ...(days ? { days } : {}) },
    });
    revalidatePath('/settings/muted-words');
    return { ok: true, muted };
  } catch (error) {
    return failure(error, 'keyword', 'We could not mute that word.');
  }
}

/** Unmutes a keyword. Sent as a query parameter, since a phrase or hashtag is awkward in a path. */
export async function unmuteKeyword(keyword: string): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/graph/muted-keywords?keyword=${encodeURIComponent(keyword)}`, {
      method: 'DELETE',
    });
    revalidatePath('/settings/muted-words');
    return { ok: true };
  } catch (error) {
    return failure(error, 'keyword', 'We could not unmute that word.');
  }
}

// ------------------------------------------------------------------ interaction limits

/**
 * Turns interaction limits on, or replaces the current ones. The duration runs from now.
 *
 * The server treats an empty `surfaces` list as "all three", so the form never sends one empty — it refuses
 * to submit instead, rather than quietly limiting more than the person picked.
 */
export async function setInteractionLimits(input: {
  durationDays: number;
  surfaces: InteractionSurface[];
  nonFollowers: boolean;
  recentFollowers: boolean;
}): Promise<ActionResult & { limits?: InteractionLimitView }> {
  if (input.surfaces.length === 0) {
    return { ok: false, code: 'NO_SURFACE' };
  }
  try {
    const limits = await api<InteractionLimitView>('/api/v1/users/me/interaction-limits', {
      method: 'PUT',
      body: input,
    });
    revalidatePath('/settings/interaction-limits');
    return { ok: true, limits };
  } catch (error) {
    if (error instanceof ApiError && error.fieldCode('durationDays')) {
      return failure(error, 'durationDays', 'We could not turn on limits.');
    }
    return failure(error, 'nonFollowers', 'We could not turn on limits.');
  }
}

/** Turns interaction limits off now. Idempotent. */
export async function clearInteractionLimits(): Promise<ActionResult> {
  try {
    await api<void>('/api/v1/users/me/interaction-limits', { method: 'DELETE' });
    revalidatePath('/settings/interaction-limits');
    return { ok: true };
  } catch (error) {
    return failure(error, 'nonFollowers', 'We could not turn off limits.');
  }
}
