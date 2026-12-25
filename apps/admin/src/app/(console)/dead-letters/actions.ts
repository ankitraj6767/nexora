'use server';

import { api, ApiError } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { DEAD_LETTER_NOTE_MAX, NOTE_MIN } from '@/lib/limits';
import { isUuid } from '@/lib/validate';
import type { DeadLetterEntry, ProfileView } from '@/lib/types';
import {
  exactPending,
  exactResolution,
  targetView,
  type DeadLetterTarget,
  type ResolutionVerb,
} from './dead-letter-receipt';

export type DeadLetterActionResult = ActionResult & { entry?: DeadLetterEntry; check?: true };
const PERMISSION = 'admin:dead-letter:resolve';
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
function unconfirmed(written: boolean): DeadLetterActionResult {
  return {
    check: true,
    error: written
      ? 'The resolution could not be confirmed. Refresh the current entry before any further action.'
      : 'The exact entry or actor could not be confirmed. No resolution was attempted. Refresh the entry.',
  };
}
function refusal(error: unknown, written: boolean): DeadLetterActionResult {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![404, 408, 409].includes(error.status)
  )
    return describeFailure(error, PERMISSION);
  return unconfirmed(written);
}
/** Resolves exactly the displayed unresolved ledger entry. The server independently enforces permissions,
 * atomic lock and replay eligibility. An uncertain result is never automatically replayed. */
async function resolve(
  displayed: DeadLetterTarget,
  verb: ResolutionVerb,
  note: string,
): Promise<DeadLetterActionResult> {
  const target = targetView(displayed);
  if (!target || (verb === 'replay' && !target.replayable))
    return { error: 'That is not a valid unresolved entry or replayable event.' };
  if (typeof note !== 'string') return { error: 'Write a valid resolution note.' };
  const trimmed = note.trim();
  if (trimmed.length < NOTE_MIN || trimmed.length > DEAD_LETTER_NOTE_MAX) {
    return {
      error: `Write ${NOTE_MIN} to ${DEAD_LETTER_NOTE_MAX} characters. It is kept on the entry and the audit row.`,
    };
  }
  const path = `/api/v1/admin/dead-letters/${encodeURIComponent(target.entry.id)}`;
  let actor: string;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', READ);
    if (!isUuid(me?.userId)) return unconfirmed(false);
    actor = me.userId;
    if (!exactPending(await api<unknown>(path, READ), target, verb)) return unconfirmed(false);
  } catch (error) {
    return refusal(error, false);
  }
  try {
    const entry = exactResolution(
      await api<unknown>(`${path}/${verb}`, {
        method: 'POST',
        expectedStatus: 200,
        body: { note: trimmed },
      }),
      target,
      verb,
      actor,
      trimmed,
    );
    if (entry)
      return {
        entry,
        success:
          verb === 'replay'
            ? 'Replayed. The event is queued for the next outbox pass. Delivery is not yet confirmed.'
            : 'Discarded. This entry is resolved without scheduling a replay.',
      };
  } catch (error) {
    return refusal(error, true);
  }
  return unconfirmed(true);
}
export async function replayDeadLetter(target: DeadLetterTarget, note: string) {
  return resolve(target, 'replay', note);
}
export async function discardDeadLetter(target: DeadLetterTarget, note: string) {
  return resolve(target, 'discard', note);
}
