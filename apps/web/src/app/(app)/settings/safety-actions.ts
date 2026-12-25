'use server';

import { api, ApiError } from '@/lib/api';
import type {
  InteractionLimitView,
  InteractionSurface,
  MuteScope,
  MutedKeywordView,
} from '@/lib/types';
import type { ActionResult } from '../actions';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
import {
  exactSafetyDuration,
  parseSafetyLimits,
  readSafetyLimits,
  sameSafetyLimits,
  validSurfaces,
  wholeSafetyJson,
  parseMutedKeywords,
  readMutedKeywords,
  sameMutedKeyword,
  safetyInstant,
} from './safety-view';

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

const MUTE_REVIEW = { ok: false, code: 'MUTE_REVIEW' } as const;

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
    !safetyInstant(view.createdAt)
  )
    return;
  if (
    days === undefined
      ? view.expiresAt != null
      : !exactSafetyDuration(view.createdAt, view.expiresAt, days)
  )
    return;
  return {
    keyword: canonical,
    scope,
    createdAt: view.createdAt,
    ...(typeof view.expiresAt === 'string' ? { expiresAt: view.expiresAt } : {}),
  };
}

type MuteResult = ActionResult & { muted?: MutedKeywordView; keywords?: MutedKeywordView[] };
function failedMuteChange(error: unknown): ActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 403, 408, 409].includes(error.status) &&
    error.code !== 'UNKNOWN'
  )
    return failure(error, 'keyword', 'Could not update your muted words.');
  return MUTE_REVIEW;
}
/** Replaces only the expected rendered word row, with exact current-owner native readback. */
export async function muteKeyword(
  userId: string,
  binding: string,
  expected: MutedKeywordView[],
  keyword: string,
  scope: MuteScope,
  days?: number,
): Promise<MuteResult> {
  const baseline = parseMutedKeywords(expected);
  if (!baseline || typeof keyword !== 'string' || !['ALL', 'FEED', 'NOTIFICATIONS'].includes(scope))
    return MUTE_REVIEW;
  const submitted = keyword.trim(),
    canonical = canonicalMuteKeyword(submitted);
  if (!canonical) return { ok: false, code: 'REQUIRED' };
  if (canonical.length > 80 || submitted.length > 320) return { ok: false, code: 'TOO_LONG' };
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 3650))
    return { ok: false, code: 'OUT_OF_RANGE' };
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return MUTE_REVIEW;
    const current = await readMutedKeywords();
    if (
      !current ||
      !sameMutedKeyword(
        baseline.find((row) => row.keyword === canonical),
        current.find((row) => row.keyword === canonical),
      )
    )
      return MUTE_REVIEW;
    let complete = false;
    const receipt = await api<unknown>('/api/v1/graph/muted-keywords', {
      method: 'POST',
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 32768,
      body: { keyword: submitted, scope, ...(days !== undefined ? { days } : {}) },
      onHeaders: (headers) => {
        complete = wholeSafetyJson(headers);
      },
    });
    const muted = complete ? confirmedMute(receipt, submitted, scope, days) : undefined;
    if (!muted) return MUTE_REVIEW;
    const keywords = await readMutedKeywords();
    const persisted = keywords?.find((row) => row.keyword === canonical);
    if (!keywords || !persisted || !sameMutedKeyword(muted, persisted)) return MUTE_REVIEW;
    return { ok: true, muted: persisted, keywords };
  } catch (error) {
    return failedMuteChange(error);
  }
}

/** Remove only an exact rendered own word row, and confirm absence in the complete own list. */
export async function unmuteKeyword(
  userId: string,
  binding: string,
  expected: MutedKeywordView,
): Promise<MuteResult> {
  const [baseline] = parseMutedKeywords([expected]) ?? [];
  if (!baseline?.keyword) return MUTE_REVIEW;
  if (canonicalMuteKeyword(baseline.keyword) !== baseline.keyword) return MUTE_REVIEW;
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return MUTE_REVIEW;
    const current = await readMutedKeywords();
    if (
      !current ||
      !sameMutedKeyword(
        baseline,
        current.find((row) => row.keyword === baseline.keyword),
      )
    )
      return MUTE_REVIEW;
    let complete = false;
    await api<void>(
      `/api/v1/graph/muted-keywords?keyword=${encodeURIComponent(baseline.keyword)}`,
      {
        method: 'DELETE',
        expectedStatus: 204,
        noRetry: true,
        rejectRedirect: true,
        onHeaders: (headers) => {
          complete = !headers.has('content-range');
        },
      },
    );
    if (!complete) return MUTE_REVIEW;
    const keywords = await readMutedKeywords();
    if (!keywords || keywords.some((row) => row.keyword === baseline.keyword)) return MUTE_REVIEW;
    return { ok: true, keywords };
  } catch (error) {
    return failedMuteChange(error);
  }
}

// ------------------------------------------------------------------ interaction limits

const LIMITS_PATH = '/api/v1/users/me/interaction-limits';
const LIMITS_REVIEW = { ok: false, code: 'LIMITS_REVIEW' } as const;
type LimitsSelection = {
  durationDays: number;
  surfaces: InteractionSurface[];
  nonFollowers: boolean;
  recentFollowers: boolean;
};
function confirmsLimits(value: unknown, input: LimitsSelection): value is InteractionLimitView {
  const limits = parseSafetyLimits(value);
  return (
    !!limits &&
    limits.active &&
    limits.nonFollowers === input.nonFollowers &&
    limits.recentFollowers === input.recentFollowers &&
    limits.surfaces.length === input.surfaces.length &&
    input.surfaces.every((surface) => limits.surfaces.includes(surface)) &&
    exactSafetyDuration(limits.enabledAt, limits.expiresAt, input.durationDays)
  );
}
function failedLimitsChange(error: unknown, field: string): ActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 403, 408, 409].includes(error.status) &&
    error.code !== 'UNKNOWN'
  )
    return failure(error, field, 'Could not update your interaction limits.');
  return LIMITS_REVIEW;
}
/** Verify the exact rendered own policy before replacing it; the server remains authoritative.
 * This precheck detects known stale views, not a conditional atomic compare-and-set. */
export async function setInteractionLimits(
  userId: string,
  binding: string,
  expected: InteractionLimitView,
  input: LimitsSelection,
): Promise<ActionResult & { limits?: InteractionLimitView }> {
  const baseline = parseSafetyLimits(expected);
  if (!baseline || !input || typeof input !== 'object' || !validSurfaces(input.surfaces))
    return LIMITS_REVIEW;
  if (!input.surfaces.length) return { ok: false, code: 'NO_SURFACE' };
  if (!Number.isInteger(input.durationDays) || input.durationDays < 1 || input.durationDays > 28)
    return { ok: false, code: 'OUT_OF_RANGE' };
  if (
    typeof input.nonFollowers !== 'boolean' ||
    typeof input.recentFollowers !== 'boolean' ||
    (!input.nonFollowers && !input.recentFollowers)
  )
    return { ok: false, code: 'REQUIRED' };
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return LIMITS_REVIEW;
    const current = await readSafetyLimits();
    if (!current || !sameSafetyLimits(baseline, current)) return LIMITS_REVIEW;
    let complete = false;
    const receipt = await api<unknown>(LIMITS_PATH, {
      method: 'PUT',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 32768,
      body: {
        durationDays: input.durationDays,
        surfaces: input.surfaces,
        nonFollowers: input.nonFollowers,
        recentFollowers: input.recentFollowers,
      },
      onHeaders: (headers) => {
        complete = wholeSafetyJson(headers);
      },
    });
    if (!complete || !confirmsLimits(receipt, input)) return LIMITS_REVIEW;
    const persisted = await readSafetyLimits();
    if (!persisted || !sameSafetyLimits(receipt, persisted, true)) return LIMITS_REVIEW;
    return { ok: true, limits: persisted };
  } catch (error) {
    return failedLimitsChange(
      error,
      error instanceof ApiError && error.fieldCode('durationDays')
        ? 'durationDays'
        : 'nonFollowers',
    );
  }
}
/** Remove only the confirmed own policy currently shown, and never fabricate an off state. */
export async function clearInteractionLimits(
  userId: string,
  binding: string,
  expected: InteractionLimitView,
): Promise<ActionResult & { limits?: InteractionLimitView }> {
  const baseline = parseSafetyLimits(expected);
  if (!baseline?.active) return LIMITS_REVIEW;
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return LIMITS_REVIEW;
    const current = await readSafetyLimits();
    if (!current || !sameSafetyLimits(baseline, current)) return LIMITS_REVIEW;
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
    if (!complete) return LIMITS_REVIEW;
    const persisted = await readSafetyLimits();
    if (!persisted || persisted.active) return LIMITS_REVIEW;
    return { ok: true, limits: persisted };
  } catch (error) {
    return failedLimitsChange(error, 'nonFollowers');
  }
}
