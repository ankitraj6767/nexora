'use server';

import { api, ApiError } from '@/lib/api';
import { readCaseNotes, type CaseNotesRead } from '@/lib/case-notes';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import {
  ESCALATION_NOTE_MAX,
  JUSTIFICATION_MIN,
  REASON_MAX,
  REVIEW_NOTE_MAX,
  REVIEW_NOTE_MIN,
} from '@/lib/limits';
import type { CaseMessages, CaseNote, DecisionOutcome } from '@/lib/types';
import { checkedDecisionOutcome, readDecisionInput } from './decision-input';
import { isUuid } from '@/lib/validate';
import { checkedMessageContext, type MessageContextScope } from './message-context-receipt';

export interface DecisionState {
  error?: string;
  /** Set when the lock expired or another reviewer took over. The reviewer has to re-claim. */
  lockLost?: boolean;
  /** The write may have reached the server; verify prior decisions before another attempt. */
  unconfirmed?: boolean;
  outcome?: DecisionOutcome;
}

const DECISION_UNCONFIRMED =
  'We could not confirm the decision was recorded. Reload the case and check its prior decisions before trying again.';

/**
 * Records exactly the command previewed by the reviewer. The API remains responsible for permissions,
 * policy and the claim token. A lost or incomplete receipt is not permission to repeat an enforcement.
 */
export async function decide(_previous: DecisionState, formData: FormData): Promise<DecisionState> {
  const input = readDecisionInput(formData);
  if (!input.ok) {
    return { error: input.error, ...(input.lockLost ? { lockLost: true } : {}) };
  }
  const { caseId, command } = input;

  try {
    const receipt = await api<unknown>(
      `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/decision`,
      { method: 'POST', body: command, expectedStatus: 201 },
    );
    const outcome = checkedDecisionOutcome(receipt, command);
    if (!outcome) {
      return { error: DECISION_UNCONFIRMED, unconfirmed: true };
    }

    // Return the accepted receipt before any navigation or refresh. Immediate Flight revalidation
    // can replace the decision form before the client sees this acknowledgement. Both the case and
    // queue are dynamic; the reviewer can explicitly refresh history or continue to the next case.
    return { outcome };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 501 && error.code === 'NOT_IMPLEMENTED') {
        return {
          error:
            'This enforcement is not implemented for the target. Reload the case before choosing a different decision.',
          unconfirmed: true,
        };
      }
      if (
        error.code === 'CASE_LOCKED' ||
        error.code === 'CASE_NOT_ASSIGNED' ||
        error.code === 'CASE_NOT_FOUND'
      ) {
        return { lockLost: true, error: error.message };
      }
      if (
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 409
      ) {
        const correction = error.fieldErrors.find(
          (field) =>
            field.code === 'APPEAL_REDUCTION_REQUIRED' ||
            (field.field === 'supersedesDecisionId' && field.code === 'MISMATCH'),
        );
        return { error: correction?.message ?? error.message };
      }
    }
    return { error: DECISION_UNCONFIRMED, unconfirmed: true };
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
export type EscalateState = ActionResult & { checkClaim?: boolean };

export async function escalateCase(caseId: string, note?: string): Promise<EscalateState> {
  if (!isUuid(caseId)) {
    return { error: 'That is not a valid case id.' };
  }
  const trimmed = note?.trim() ?? '';
  if (trimmed.length > ESCALATION_NOTE_MAX) {
    return { error: `An escalation note can be at most ${ESCALATION_NOTE_MAX} characters.` };
  }
  try {
    const receipt = await api<void>(
      `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/escalate`,
      {
        method: 'POST',
        body: trimmed ? { note: trimmed } : {},
        expectedStatus: 204,
      },
    );
    if (receipt !== undefined) throw new ApiError(204, undefined, 'Unexpected receipt');
  } catch (error) {
    if (
      error instanceof ApiError &&
      ['CASE_LOCKED', 'CASE_NOT_ASSIGNED', 'CASE_NOT_FOUND'].includes(error.code)
    ) {
      return { error: error.message, code: error.code, checkClaim: true };
    }
    if (
      !(error instanceof ApiError) ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300) ||
      [408, 409].includes(error.status)
    ) {
      return {
        error:
          'We could not confirm the escalation. Reload the case and check its claim and notes before trying again.',
        checkClaim: true,
      };
    }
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
  if (!isUuid(caseId)) {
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
      expectedStatus: 201,
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 409
    ) {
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
    note.body !== trimmed ||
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
  scope: MessageContextScope = {},
): Promise<ActionResult & { messages?: CaseMessages }> {
  if (
    !isUuid(caseId) ||
    !scope ||
    typeof scope !== 'object' ||
    Array.isArray(scope) ||
    (scope.anchorMessageId !== undefined && !isUuid(scope.anchorMessageId)) ||
    (scope.subjectId !== undefined && !isUuid(scope.subjectId))
  ) {
    return { error: 'That is not a valid case context.' };
  }
  if (typeof justification !== 'string') return { error: 'Write a valid justification.' };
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
    const receipt = await api<unknown>(
      `/api/v1/moderation/cases/${encodeURIComponent(caseId)}/messages`,
      { justification: folded, expectedStatus: 200 },
    );
    const messages = checkedMessageContext(receipt, caseId, scope);
    if (!messages)
      return {
        error:
          'We could not confirm the exact reported message context. Nothing has been displayed; the read may have been audited.',
      };
    return { messages, success: 'Read and recorded in the audit trail with your reason.' };
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status >= 500 ||
      (error.status >= 200 && error.status < 300) ||
      error.status === 408
    ) {
      return {
        error:
          'We could not confirm the reported message read. Nothing has been displayed; the read may have been audited.',
      };
    }
    return describeFailure(error, 'moderation:message:read:case (and the case assigned to you)');
  }
}
