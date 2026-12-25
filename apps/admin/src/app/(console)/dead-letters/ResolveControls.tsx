'use client';

import { useRef, useState } from 'react';
import { DEAD_LETTER_NOTE_MAX, NOTE_MIN } from '@/lib/limits';
import { NoteAction } from '../NoteAction';
import { discardDeadLetter, replayDeadLetter, type DeadLetterActionResult } from './actions';
import type { DeadLetterTarget } from './dead-letter-receipt';

/**
 * Replay and discard for one unresolved entry.
 *
 * Replay is rendered only when the server reported the entry `replayable`; otherwise the reason it is not
 * is stated in its place, because a Replay button that answers `409` is a control that exists to fail.
 */
export function ResolveControls({ target }: { target: DeadLetterTarget }) {
  const { entry, replayable, outboxRowExists, outboxPublished } = target;
  const { eventType, consumerName } = entry;
  const [blocked, setBlocked] = useState(false);
  const locked = useRef(false);
  const inFlight = useRef(false);
  const run = async (
    action: () => Promise<DeadLetterActionResult>,
  ): Promise<DeadLetterActionResult> => {
    if (locked.current || inFlight.current)
      return { error: 'Refresh the entry before another resolution.' };
    inFlight.current = true;
    let result: DeadLetterActionResult;
    try {
      result = await action();
    } catch {
      result = {
        check: true,
        error:
          'The resolution could not be confirmed. Refresh the current entry before any further action.',
      };
    } finally {
      inFlight.current = false;
    }
    if (result.check || result.success) {
      locked.current = true;
      setBlocked(true);
    }
    return result;
  };
  const handler = consumerName ? `the ${consumerName} handler` : 'every handler';

  return (
    <div className="space-y-12">
      {blocked ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          Refresh entry
        </button>
      ) : null}
      <div className="grid gap-24 md:grid-cols-2">
        <section aria-label="Replay" className="space-y-8">
          <h3 className="text-sm font-semibold text-text">Replay</h3>
          {replayable ? (
            <NoteAction
              label="Replay event"
              title={`Replay ${eventType}?`}
              confirmLabel="Replay"
              tone="primary"
              noteLabel="What was fixed"
              hint="Replay once the cause is fixed. The note is kept on the entry, prefixed REPLAYED."
              minLength={NOTE_MIN}
              maxLength={DEAD_LETTER_NOTE_MAX}
              pendingLabel="Replaying…"
              consequence={
                <p>
                  The event runs through every handler again — not only {handler}. Handlers are
                  expected to be idempotent; one that is not will apply its effect twice.
                </p>
              }
              disabled={blocked}
              run={(note) => run(() => replayDeadLetter(target, note))}
            />
          ) : (
            <p className="text-sm text-text-muted">
              {!outboxRowExists
                ? 'Cannot be replayed: its outbox row no longer exists, so there is nothing to re-run. Discard it with a note instead.'
                : outboxPublished
                  ? 'Cannot be replayed: the outbox row is already published. Discard it with a note if nothing further is owed.'
                  : 'Cannot be replayed right now.'}
            </p>
          )}
        </section>
        <section aria-label="Discard" className="space-y-8">
          <h3 className="text-sm font-semibold text-text">Discard</h3>
          <NoteAction
            label="Discard event"
            title={`Discard ${eventType}?`}
            confirmLabel="Discard"
            tone="danger"
            noteLabel="Why it will not be delivered"
            hint="Recorded on the entry, prefixed DISCARDED, and on the audit row."
            minLength={NOTE_MIN}
            maxLength={DEAD_LETTER_NOTE_MAX}
            pendingLabel="Discarding…"
            consequence={
              <p>
                Resolves this entry without scheduling replay. It does not undo an already delivered
                effect or cancel an event another operator has already queued.
              </p>
            }
            disabled={blocked}
            run={(note) => run(() => discardDeadLetter(target, note))}
          />
        </section>
      </div>
    </div>
  );
}
