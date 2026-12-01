'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { formInteger, formString } from '@/lib/form';
import { readCaseNotes, type CaseNotesRead } from '@/lib/case-notes';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import {
  ESCALATION_NOTE_MAX,
  JUSTIFICATION_MIN,
  REASON_MAX,
  REVIEW_NOTE_MAX,
  REVIEW_NOTE_MIN,
} from '@/lib/limits';
import {
  DURATION_REQUIRED,
  type CaseMessages,
  type CaseNote,
  type DecisionAction,
  type DecisionOutcome,
} from '@/lib/types';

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
 * <h2>The note is kept on the case</h2>
 * `CaseService.escalate` stores `EscalateRequest.note` as an `ESCALATION` case note with the queue the case
 * left and the queue it went to, so the next reviewer reads it in the case's notes panel. The note is
 * optional; an escalation without one still leaves an `ESCALATION` note recording the move.
 */
export async function escalateCase(caseId: string, note?: string): Promise<ActionResult> {
  if (!/^[0-9a-f-]{36}$/i.test(caseId)) {
    return { error: 'That is not a valid case id.' };
  }
  const trimmed = note?.trim() ?? '';
  if (trimmed.length > ESCALATION_NOTE_MAX) {
    return { error: `An escalation note can be at most ${ESCALATION_NOTE_MAX} characters.` };
  }
  try {
    await api<void>(`/api/v1/moderation/cases/${encodeURIComponent(caseId)}/escalate`, {
      method: 'POST',
      body: trimmed ? { note: trimmed } : {},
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

const CASE_ID_PATTERN = /^[0-9a-f-]{36}$/i;
const NOTE_RECEIPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Appends a reviewer note to a case. Append-only on the server (V1066): there is no edit or delete, so a
 * correction is a new note, and the form says so.
 */
export async function addCaseNote(
  caseId: string,
  body: string,
  pageRequest?: { cursor?: string },
): Promise<ActionResult & { recorded?: true; unconfirmed?: true; notes?: CaseNotesRead }> {
  if (!CASE_ID_PATTERN.test(caseId)) {
    return { error: 'That is not a valid case id.' };
  }
  const trimmed = body.trim();
  if (trimmed.length < REVIEW_NOTE_MIN || trimmed.length > REVIEW_NOTE_MAX) {
    return {
      error: `A note must be between ${REVIEW_NOTE_MIN} and ${REVIEW_NOTE_MAX} characters.`,
    };
  }
  let note: CaseNote;
  try {
    note = await api<CaseNote>(`/api/v1/moderation/cases/${encodeURIComponent(caseId)}/notes`, {
      method: 'POST',
      body: { body: trimmed },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return describeFailure(error, 'moderation:case:comment');
    }
    return { unconfirmed: true };
  }
  if (
    !note ||
    typeof note.noteId !== 'string' ||
    !NOTE_RECEIPT_ID.test(note.noteId) ||
    typeof note.authorId !== 'string' ||
    !NOTE_RECEIPT_ID.test(note.authorId) ||
    note.byYou !== true ||
    note.kind !== 'COMMENT' ||
    typeof note.body !== 'string' ||
    !note.body ||
    typeof note.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(note.createdAt))
  ) {
    return { unconfirmed: true };
  }
  // Replace implicit route revalidation with the authoritative notes page. This does not re-read
  // unrelated case panels, replay the append, or insert the POST receipt into an ordered page.
  const notes = pageRequest ? await readCaseNotes(caseId, pageRequest.cursor) : undefined;
  return {
    recorded: true,
    notes,
    success: 'Note added. Notes cannot be edited or deleted; add another to correct it.',
  };
}

/**
 * Reads the reported private message and the few around it, for the reviewer holding the case.
 *
 * The strictest read in the console: `moderation:message:read:case`, a justification, a fifteen-minute
 * step-up (the caller's `useStepUp` handles `needsStepUp` and retries), and the case must be assigned to
 * the caller with a live lock. The justification is folded to one printable-ASCII line because it travels
 * as a header, exactly as `readContent` does.
 */
export async function readCaseMessages(
  caseId: string,
  justification: string,
): Promise<ActionResult & { messages?: CaseMessages }> {
  if (!CASE_ID_PATTERN.test(caseId)) {
    return { error: 'That is not a valid case id.' };
  }
  const folded = justification.replace(/\s+/g, ' ').trim();
  if (folded.length < JUSTIFICATION_MIN) {
    return {
      error: `Write at least ${JUSTIFICATION_MIN} characters explaining why. This is recorded against your account.`,
    };
  }
  if (folded.length > REASON_MAX) {
    return { error: `The justification can be at most ${REASON_MAX} characters.` };
  }
  if (!/^[\x20-\x7E]+$/.test(folded)) {
    return {
      error:
        'Use plain ASCII characters in the justification. It is sent as a request header, which cannot carry other characters.',
    };
  }
  try {
    const messages = await api<CaseMessages>(
      `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/messages`,
      { justification: folded },
    );
    return { messages, success: 'Read and recorded in the audit trail with your reason.' };
  } catch (error) {
    return describeFailure(error, 'moderation:message:read:case (and the case assigned to you)');
  }
}
