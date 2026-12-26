'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import type { AppealDecided, AppealOutcome } from '@/lib/types';
import {
  APPEAL_ID,
  checkedAppealDecision,
  isAppealOutcome,
  reversesOriginal,
} from './review-context';

export type AppealActionResult = ActionResult & {
  decided?: AppealDecided;
  /** An appeal is terminal or its write receipt was uncertain; check a fresh queue before retrying. */
  reloadRequired?: true;
};

const UNCONFIRMED =
  'We could not confirm the appeal update. Reload the queue and check its status before trying again.';

function appealFailure(error: unknown, permission: string): AppealActionResult {
  if (
    !(error instanceof ApiError) ||
    error.status >= 500 ||
    (error.status >= 200 && error.status < 300) ||
    error.status === 408
  ) {
    return { error: UNCONFIRMED, reloadRequired: true };
  }
  return {
    ...describeFailure(error, permission),
    ...(error.status === 404 || error.status === 409 ? { reloadRequired: true } : {}),
  };
}

/**
 * Takes an appeal into review.
 *
 * Needs `appeals:appeal:assign` (`SENIOR_MODERATOR` and above). The server refuses the original decider
 * and the appellant — the separation that makes an appeal a second opinion rather than the same one twice.
 */
export async function assignAppeal(appealId: string): Promise<AppealActionResult> {
  if (!APPEAL_ID.test(appealId)) {
    return { error: 'That is not a valid appeal id.' };
  }
  try {
    const receipt = await api<void>(
      `/api/v1/moderation/appeals/${encodeURIComponent(appealId)}/assign`,
      {
        method: 'POST',
        expectedStatus: 204,
      },
    );
    if (receipt !== undefined) throw new ApiError(204, undefined, 'Unexpected receipt');
  } catch (error) {
    return appealFailure(error, 'appeals:appeal:assign');
  }
  return { success: 'Assigned to you. The appeal is now in review.' };
}

/**
 * Decides an appeal.
 *
 * <h2>The note is what the appellant reads</h2>
 * Unlike a case decision's rationale, which is internal, this note is the answer the person receives. The
 * server requires it for an outcome that reverses the original — "overturned" with no reason is a reversal
 * nobody can learn from — and it is checked here too so the reviewer is told before the request.
 *
 * <h2>What the server enforces that this does not</h2>
 * That the reviewer did not make the original decision, is not the appellant, and — for a severe original
 * such as a ban — holds `appeals:appeal:decide:severe`. All three are `403`s shown verbatim.
 */
export async function decideAppeal(
  appealId: string,
  outcome: AppealOutcome,
  note: string,
): Promise<AppealActionResult> {
  if (!APPEAL_ID.test(appealId)) {
    return { error: 'That is not a valid appeal id.' };
  }
  if (!isAppealOutcome(outcome)) {
    return { error: 'Choose an outcome.' };
  }
  if (typeof note !== 'string') {
    return { error: 'Write a valid note or leave it blank.' };
  }
  const trimmed = note.trim();
  if (reversesOriginal(outcome) && trimmed.length === 0) {
    return { error: 'Explain what changed. The appellant reads this.' };
  }
  if (trimmed.length > 2000) {
    return { error: 'The note can be at most 2000 characters.' };
  }
  let receipt: unknown;
  try {
    receipt = await api<unknown>(
      `/api/v1/moderation/appeals/${encodeURIComponent(appealId)}/decision`,
      {
        method: 'POST',
        expectedStatus: 200,
        body: { outcome, ...(trimmed ? { note: trimmed } : {}) },
      },
    );
  } catch (error) {
    return appealFailure(error, 'appeals:appeal:decide');
  }
  const decided = checkedAppealDecision(receipt, appealId, outcome);
  if (decided === null) {
    return { error: UNCONFIRMED, reloadRequired: true };
  }
  /*
   * No revalidatePath. A revalidation from a Server Action re-renders the current page, and this item
   * leaves the list it is rendered in once decided — so the row, and the outcome it is showing, would
   * unmount before anybody could read it. The page is dynamic and uncached, so the next navigation
   * reads the queue fresh anyway.
   */
  return {
    decided,
    success:
      decided.outcome === 'MODIFIED'
        ? 'Appeal modified. The original decision was reversed. The lesser decision is still pending in the reopened case.'
        : decided.originalReversed
          ? `Appeal ${decided.outcome.toLowerCase()}. The original decision was reversed.`
          : `Appeal ${decided.outcome.toLowerCase()}. The original decision stands.`,
  };
}
