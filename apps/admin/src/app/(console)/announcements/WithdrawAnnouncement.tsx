'use client';

import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import { NoteAction } from '../NoteAction';
import { withdrawAnnouncement } from './actions';

/**
 * Withdraws an announcement.
 *
 * Soft-delete on the server — the row stays, with `withdrawnAt` — but it cannot be undone from any route:
 * a withdrawn announcement is refused for edit. So it is confirmed, and the reason is the justification
 * header the route requires.
 */
export function WithdrawAnnouncement({ id, title }: { id: string; title: string }) {
  return (
    <NoteAction
      label="Withdraw"
      title={`Withdraw “${title}”?`}
      confirmLabel="Withdraw"
      noteLabel="Why it is being withdrawn"
      hint="Recorded on the audit row. A withdrawn announcement cannot be edited or restored — publish a new one instead."
      minLength={JUSTIFICATION_MIN}
      maxLength={REASON_MAX}
      pendingLabel="Withdrawing…"
      consequence={<p>It stops showing on every client on their next fetch, for every viewer.</p>}
      run={(note) => withdrawAnnouncement(id, note)}
      onDone={() => {
        // Re-read the committed terminal state as a document. A soft refresh can leave the old
        // editor and withdrawal control mounted even after the server renders the withdrawn state.
        if (window.location.pathname.toLowerCase() === `/announcements/${id.toLowerCase()}`) {
          window.location.reload();
        }
      }}
    />
  );
}
