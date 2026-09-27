'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formInteger, formString } from '@/lib/form';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { DURATION_REQUIRED, type DecisionAction, type DecisionOutcome } from '@/lib/types';

export interface DecisionState {
  error?: string;
  /** Set when the lock expired or another reviewer took over. The reviewer has to re-claim. */
  lockLost?: boolean;
  outcome?: DecisionOutcome;
}

/**
 * Records a decision.
 *
 * <h2>Client-side validation here duplicates the server, deliberately</h2>
 * The server refuses a category as a policy rule and refuses a temporary action with no duration. Those
 * checks are repeated below not because the server might miss them — it will not — but because the cost
 * of discovering them server-side is a lost lock: the reviewer has already spent their claim window
 * composing a rationale, and a `400` sends them back to a form whose state Next has to rebuild. Failing
 * fast keeps the claim.
 *
 * <h2>`409 CASE_LOCKED` is the one error worth its own state</h2>
 * It means the lock token is stale — twenty minutes lapsed, or a lead reassigned the case. Rendering it
 * as a generic error would invite the reviewer to retry, which cannot succeed. `lockLost` is what lets
 * the form say "re-claim this case" instead.
 */
export async function decide(_previous: DecisionState, formData: FormData): Promise<DecisionState> {
  // formString, not String(formData.get(...) ?? ''). FormData.get returns `string | File | null`, so the
  // old form was well typed and could still put the literal "[object Object]" into a policy citation or
  // an audit rationale for any request that sent a file part. See lib/form.ts.
  const caseId = formString(formData, 'caseId');
  const lockToken = formString(formData, 'lockToken');
  const action = formString(formData, 'action') as DecisionAction;
  const policyRule = formString(formData, 'policyRule');
  const rationale = formString(formData, 'rationale');

  if (!caseId || !lockToken) {
    return {
      lockLost: true,
      error: 'This page has lost its claim on the case. Re-claim it to decide.',
    };
  }
  if (!action) {
    return { error: 'Choose an action.' };
  }

  /*
   * The policy rule is required and a category is not one.
   *
   * The server enforces this and the reason is worth restating where a reviewer will read it: the rule
   * cited here is what the subject is told, and what their appeal is answered against. "Violates our
   * guidelines" is not something anybody can contest, so a decision carrying it is a decision that has
   * removed the appeal right in practice while appearing to preserve it.
   */
  if (policyRule.length < 8) {
    return {
      error:
        'Cite the specific rule broken, not a category. This is what the account is told and what their appeal is answered against.',
    };
  }

  let durationSeconds: number | undefined;
  if (DURATION_REQUIRED.includes(action)) {
    // formInteger returns null for absent, non-numeric and unsafe values alike, so the guard below
    // covers all of them. It also refuses "12abc" and "1e5", which Number() and parseInt each accept in
    // their own different and wrong way.
    const parsed = formInteger(formData, 'durationSeconds');
    if (parsed === null || parsed <= 0) {
      return {
        error: `${action} needs a duration. A temporary action with no end is a permanent one nobody chose.`,
      };
    }
    durationSeconds = parsed;
  }

  try {
    const outcome = await api<DecisionOutcome>(
      `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/decision`,
      {
        method: 'POST',
        body: {
          action,
          lockToken,
          policyRule,
          // Sent only when written. The server treats it as optional internal prose and never shows it
          // to the subject; an empty string would store a blank rationale rather than none.
          ...(rationale ? { rationale } : {}),
          ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        },
      },
    );

    revalidatePath('/queues');
    revalidatePath(`/cases/${caseId}`);
    return { outcome };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'CASE_LOCKED') {
        return { lockLost: true, error: error.message };
      }
      return { error: error.message };
    }
    return { error: 'We could not reach the API. Try again.' };
  }
}

/**
 * Escalates a case to a more senior queue.
 *
 * Returns it to the queue rather than keeping it assigned, matching the server: the point of escalating
 * is different eyes, and staying assigned to the escalator means it never reaches them. The server only
 * lets the reviewer who holds the case escalate it.
 *
 * <h2>No note is sent</h2>
 * `EscalateRequest` accepts a `note`, but `CaseService.escalate` only logs whether one was present — it is
 * not stored on the case, the audit row, or anywhere the next reviewer could read it. A note field here
 * would ask a reviewer to write guidance that nobody will ever see, so it is omitted until the server
 * keeps it.
 */
export async function escalateCase(caseId: string): Promise<ActionResult> {
  if (!/^[0-9a-f-]{36}$/i.test(caseId)) {
    return { error: 'That is not a valid case id.' };
  }
  try {
    await api<void>(`/api/v1/moderation/cases/${encodeURIComponent(caseId)}/escalate`, {
      method: 'POST',
    });
  } catch (error) {
    return describeFailure(error, 'moderation:case:escalate');
  }
  /*
   * No revalidatePath. Revalidating from a Server Action re-renders the current page, and once escalated
   * the case is no longer assigned to this reviewer — so the Escalate panel, and the confirmation it is
   * showing, would unmount mid-sentence. Every console page is dynamic and uncached, so the queue and
   * the escalations screen read fresh on the next navigation.
   */
  return {
    success:
      'Escalated. The case has left your hands and gone to a more senior queue — or stayed where it is, if it was already at the top.',
  };
}
