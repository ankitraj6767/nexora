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
  const unconfirmed =
    'Could not confirm that the word was unmuted. Reload this page before trying again.';
  try {
    let complete = false;
    await api<void>(`/api/v1/graph/muted-keywords?keyword=${encodeURIComponent(keyword)}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete = !headers.has('content-range');
      },
    });
    if (!complete) return { ok: false, error: unconfirmed };
    revalidatePath('/settings/muted-words');
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return failure(error, 'keyword', unconfirmed);
    }
    return { ok: false, error: unconfirmed };
  }
}

// ------------------------------------------------------------------ interaction limits

const LIMITS_PATH = '/api/v1/users/me/interaction-limits';
const LIMITS_PAGE = '/settings/interaction-limits';
const UNCONFIRMED_LIMITS =
  'Could not confirm your interaction limits. Reload this page before trying again.';

type LimitsSelection = {
  durationDays: number;
  surfaces: InteractionSurface[];
  nonFollowers: boolean;
  recentFollowers: boolean;
};

function confirmsLimits(value: unknown, input: LimitsSelection): value is InteractionLimitView {
  if (!value || typeof value !== 'object') return false;
  const limits = value as Record<string, unknown>;
  const surfaces = limits.surfaces;
  if (
    limits.active !== true ||
    limits.nonFollowers !== input.nonFollowers ||
    limits.recentFollowers !== input.recentFollowers ||
    !Array.isArray(surfaces) ||
    surfaces.length !== input.surfaces.length ||
    new Set(surfaces).size !== input.surfaces.length ||
    !input.surfaces.every((surface) => surfaces.includes(surface)) ||
    typeof limits.enabledAt !== 'string' ||
    typeof limits.expiresAt !== 'string'
  ) {
    return false;
  }
  const enabledAt = Date.parse(limits.enabledAt);
  const expiresAt = Date.parse(limits.expiresAt);
  return (
    Number.isInteger(input.durationDays) &&
    input.durationDays >= 1 &&
    input.durationDays <= 28 &&
    expiresAt - enabledAt === input.durationDays * 86_400_000
  );
}

function failedLimitsChange(error: unknown, field: string): ActionResult {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return failure(error, field, UNCONFIRMED_LIMITS);
  }
  return { ok: false, error: UNCONFIRMED_LIMITS };
}

/**
 * Turns interaction limits on, or replaces the current ones. The duration runs from now.
 *
 * The server treats an empty `surfaces` list as "all three", so the form never sends one empty — it refuses
 * to submit instead, rather than quietly limiting more than the person picked.
 */
export async function setInteractionLimits(
  input: LimitsSelection,
): Promise<ActionResult & { limits?: InteractionLimitView }> {
  if (input.surfaces.length === 0) {
    return { ok: false, code: 'NO_SURFACE' };
  }
  try {
    let completeJson = false;
    const limits = await api<unknown>(LIMITS_PATH, {
      method: 'PUT',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      body: input,
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    if (!completeJson || !confirmsLimits(limits, input)) {
      return { ok: false, error: UNCONFIRMED_LIMITS };
    }
    revalidatePath(LIMITS_PAGE);
    return { ok: true, limits };
  } catch (error) {
    return failedLimitsChange(
      error,
      error instanceof ApiError && error.fieldCode('durationDays')
        ? 'durationDays'
        : 'nonFollowers',
    );
  }
}

/** Turns interaction limits off now. Idempotent. */
export async function clearInteractionLimits(): Promise<ActionResult> {
  try {
    let complete = false;
    await api<void>(LIMITS_PATH, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete = !headers.has('content-range');
      },
    });
    if (!complete) return { ok: false, error: UNCONFIRMED_LIMITS };
    revalidatePath(LIMITS_PAGE);
    return { ok: true };
  } catch (error) {
    return failedLimitsChange(error, 'nonFollowers');
  }
}
