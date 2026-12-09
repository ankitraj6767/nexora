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

const UNCONFIRMED_MUTE =
  'Could not confirm that the word was muted. Reload this page before trying again.';

// Match the existing native MutedKeywordMatcher receipt, not the raw input.
// Only these diacritic blocks are stripped: other marks (such as Hindi vowel signs) stay.
function canonicalMuteKeyword(keyword: string): string {
  // The API's String.strip also removes Java whitespace left by JavaScript trim.
  const javaSpace = (cp: number) =>
    (cp >= 9 && cp <= 13) ||
    (cp >= 0x1c && cp <= 0x20) ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a && cp !== 0x2007) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x205f ||
    cp === 0x3000;
  let start = 0;
  let end = keyword.length;
  while (start < end && javaSpace(keyword.charCodeAt(start))) start++;
  while (end > start && javaSpace(keyword.charCodeAt(end - 1))) end--;
  const stripped = keyword.slice(start, end);
  const folded = Array.from(stripped.normalize('NFKD'))
    .filter((char) => {
      const cp = char.codePointAt(0) ?? 0;
      return !(
        (cp >= 0x0300 && cp <= 0x036f) ||
        (cp >= 0x1ab0 && cp <= 0x1aff) ||
        (cp >= 0x1dc0 && cp <= 0x1dff) ||
        (cp >= 0x20d0 && cp <= 0x20ff) ||
        (cp >= 0xfe20 && cp <= 0xfe2f)
      );
    })
    .join('')
    .normalize('NFC')
    .toLowerCase();
  const tokens = folded.match(/[\p{L}\p{Nd}\p{M}_]+/gu) ?? [];
  return tokens.length === 1 && /^[#＃]/u.test(stripped) ? '#' + tokens[0] : tokens.join(' ');
}

function confirmedMute(
  receipt: unknown,
  keyword: string,
  scope: MuteScope,
  days: number | undefined,
): MutedKeywordView | undefined {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return;
  const view = receipt as Record<string, unknown>;
  const canonical = canonicalMuteKeyword(keyword);
  if (
    !canonical ||
    view.keyword !== canonical ||
    view.scope !== scope ||
    typeof view.createdAt !== 'string'
  )
    return;
  const createdAt = Date.parse(view.createdAt);
  if (
    !Number.isFinite(createdAt) ||
    (days === undefined
      ? view.expiresAt != null
      : typeof view.expiresAt !== 'string' ||
        Date.parse(view.expiresAt) - createdAt !== days * 86_400_000)
  )
    return;
  return {
    keyword: canonical,
    scope,
    createdAt: view.createdAt,
    ...(typeof view.expiresAt === 'string' ? { expiresAt: view.expiresAt } : {}),
  };
}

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
  const submitted = keyword.trim();
  if (!submitted) {
    return { ok: false, code: 'REQUIRED' };
  }
  const duration = days == null || days === 0 || Number.isNaN(days) ? undefined : days;
  try {
    let completeJson = false;
    const receipt = await api<unknown>('/api/v1/graph/muted-keywords', {
      method: 'POST',
      body: { keyword: submitted, scope, ...(duration !== undefined ? { days: duration } : {}) },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ===
            'application/json';
      },
    });
    const muted = completeJson ? confirmedMute(receipt, submitted, scope, duration) : undefined;
    if (!muted) return { ok: false, error: UNCONFIRMED_MUTE };
    revalidatePath('/settings/muted-words');
    return { ok: true, muted };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return failure(error, 'keyword', UNCONFIRMED_MUTE);
    }
    return { ok: false, error: UNCONFIRMED_MUTE };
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
