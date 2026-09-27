'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import type { AppealDecided, AppealOutcome } from '@/lib/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOMES: readonly AppealOutcome[] = ['UPHELD', 'OVERTURNED', 'MODIFIED', 'INVALID'];

/** `OVERTURNED` and `MODIFIED` reverse the original, and the server refuses them without a note. */
const REVERSING: readonly AppealOutcome[] = ['OVERTURNED', 'MODIFIED'];

/**
 * Takes an appeal into review.
 *
 * Needs `appeals:appeal:assign` (`SENIOR_MODERATOR` and above). The server refuses the original decider
 * and the appellant — the separation that makes an appeal a second opinion rather than the same one twice.
 */
export async function assignAppeal(appealId: string): Promise<ActionResult> {
  if (!UUID.test(appealId)) {
    return { error: 'That is not a valid appeal id.' };
  }
  try {
    await api<void>(`/api/v1/moderation/appeals/${encodeURIComponent(appealId)}/assign`, {
      method: 'POST',
    });
  } catch (error) {
    return describeFailure(error, 'appeals:appeal:assign');
  }
  revalidatePath('/appeals');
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
): Promise<ActionResult & { decided?: AppealDecided }> {
  if (!UUID.test(appealId)) {
    return { error: 'That is not a valid appeal id.' };
  }
  if (!OUTCOMES.includes(outcome)) {
    return { error: 'Choose an outcome.' };
  }
  const trimmed = note.trim();
  if (REVERSING.includes(outcome) && trimmed.length === 0) {
    return { error: 'Explain what changed. The appellant reads this.' };
  }
  if (trimmed.length > 2000) {
    return { error: 'The note can be at most 2000 characters.' };
  }
  let decided: AppealDecided;
  try {
    decided = await api<AppealDecided>(
      `/api/v1/moderation/appeals/${encodeURIComponent(appealId)}/decision`,
      { method: 'POST', body: { outcome, ...(trimmed ? { note: trimmed } : {}) } },
    );
  } catch (error) {
    return describeFailure(error, 'appeals:appeal:decide');
  }
  /*
   * No revalidatePath. A revalidation from a Server Action re-renders the current page, and this item
   * leaves the list it is rendered in once decided — so the row, and the outcome it is showing, would
   * unmount before anybody could read it. The page is dynamic and uncached, so the next navigation
   * reads the queue fresh anyway.
   */
  return {
    decided,
    success: decided.originalReversed
      ? `Appeal ${decided.outcome.toLowerCase()}. The original decision was reversed and its strike, label or restriction undone.`
      : `Appeal ${decided.outcome.toLowerCase()}. The original decision stands.`,
  };
}
