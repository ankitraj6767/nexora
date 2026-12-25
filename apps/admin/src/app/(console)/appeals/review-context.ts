import {
  DURATION_REQUIRED,
  type AppealDecided,
  type AppealOutcome,
  type OriginalAppealDecision,
  type QueuedAppeal,
} from '@/lib/types';

export const APPEAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOMES: readonly AppealOutcome[] = ['UPHELD', 'OVERTURNED', 'MODIFIED', 'INVALID'];

export function isAppealOutcome(outcome: unknown): outcome is AppealOutcome {
  return typeof outcome === 'string' && (OUTCOMES as readonly string[]).includes(outcome);
}

export function reversesOriginal(outcome: AppealOutcome): boolean {
  return outcome === 'OVERTURNED' || outcome === 'MODIFIED';
}

/** Do not offer a decision on older, unavailable or internally inconsistent original context. */
export function appealReviewContext(appeal: QueuedAppeal): OriginalAppealDecision | null {
  if (appeal.canDecide !== true) return null;
  const original = appeal.originalDecision;
  if (
    typeof original !== 'object' ||
    original === null ||
    typeof original.caseId !== 'string' ||
    !APPEAL_ID.test(original.caseId) ||
    typeof original.action !== 'string' ||
    original.action.trim() === '' ||
    typeof original.policyRule !== 'string' ||
    original.policyRule.trim() === ''
  ) {
    return null;
  }
  const duration = original.durationSeconds;
  const requiresDuration = (DURATION_REQUIRED as readonly string[]).includes(original.action);
  if (
    (duration == null && requiresDuration) ||
    (duration != null && (!Number.isSafeInteger(duration) || duration <= 0))
  ) {
    return null;
  }
  return original;
}

/** An appeal write is confirmed only when the receipt is bound to its exact id and chosen outcome. */
export function checkedAppealDecision(
  raw: unknown,
  appealId: string,
  outcome: AppealOutcome,
): AppealDecided | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const result = raw as Record<string, unknown>;
  if (
    result.appealId !== appealId ||
    result.outcome !== outcome ||
    result.originalReversed !== reversesOriginal(outcome)
  ) {
    return null;
  }
  return { appealId, outcome, originalReversed: reversesOriginal(outcome) };
}
