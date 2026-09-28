'use server';

import { revalidatePath } from 'next/cache';
import { api } from '@/lib/api';
import { describeFailure, type ActionResult } from '@/lib/action-result';
import { DEAD_LETTER_NOTE_MAX, NOTE_MIN } from '@/lib/limits';
import { isUuid } from '@/lib/validate';
import type { DeadLetterEntry } from '@/lib/types';

/**
 * Resolving a dead letter: replay it through every handler, or record that it will not be delivered.
 *
 * Both need `admin:dead-letter:resolve` and a note (3–900 characters), and both are audited. Replay is
 * refused with `409` unless the outbox row still exists unpublished — the detail's `replayable` flag is
 * that same check, so the console only offers Replay when it would be accepted.
 */
async function resolve(
  entryId: string,
  verb: 'replay' | 'discard',
  note: string,
): Promise<ActionResult & { entry?: DeadLetterEntry }> {
  if (!isUuid(entryId)) {
    return { error: 'That is not a valid id.' };
  }
  const trimmed = note.trim();
  if (trimmed.length < NOTE_MIN || trimmed.length > DEAD_LETTER_NOTE_MAX) {
    return {
      error: `Write ${NOTE_MIN} to ${DEAD_LETTER_NOTE_MAX} characters. It is kept on the entry and the audit row.`,
    };
  }
  let entry: DeadLetterEntry;
  try {
    entry = await api<DeadLetterEntry>(
      `/api/v1/admin/dead-letters/${encodeURIComponent(entryId)}/${verb}`,
      { method: 'POST', body: { note: trimmed } },
    );
  } catch (error) {
    return describeFailure(error, 'admin:dead-letter:resolve');
  }
  revalidatePath('/dead-letters');
  revalidatePath(`/dead-letters/${entryId}`);
  return {
    entry,
    success:
      verb === 'replay'
        ? 'Replayed. The event goes back through every handler on the next outbox pass.'
        : 'Discarded. The event will not be delivered, and your note says why.',
  };
}

export async function replayDeadLetter(entryId: string, note: string) {
  return resolve(entryId, 'replay', note);
}

export async function discardDeadLetter(entryId: string, note: string) {
  return resolve(entryId, 'discard', note);
}
