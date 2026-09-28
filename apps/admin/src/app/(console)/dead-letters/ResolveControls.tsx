'use client';

import { useRouter } from 'next/navigation';
import { DEAD_LETTER_NOTE_MAX, NOTE_MIN } from '@/lib/limits';
import { NoteAction } from '../NoteAction';
import { discardDeadLetter, replayDeadLetter } from './actions';

/**
 * Replay and discard for one unresolved entry.
 *
 * Replay is rendered only when the server reported the entry `replayable`; otherwise the reason it is not
 * is stated in its place, because a Replay button that answers `409` is a control that exists to fail.
 */
export function ResolveControls({
  entryId,
  eventType,
  consumerName,
  replayable,
  outboxRowExists,
  outboxPublished,
}: {
  entryId: string;
  eventType: string;
  consumerName?: string;
  replayable: boolean;
  outboxRowExists: boolean;
  outboxPublished: boolean;
}) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const handler = consumerName ? `the ${consumerName} handler` : 'every handler';

  return (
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
            run={(note) => replayDeadLetter(entryId, note)}
            onDone={refresh}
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
              The event is marked resolved and never delivered to {handler}. Whatever it would have
              done — a notification, an index update, a counter — does not happen.
            </p>
          }
          run={(note) => discardDeadLetter(entryId, note)}
          onDone={refresh}
        />
      </section>
    </div>
  );
}
