'use client';

import { useRouter } from 'next/navigation';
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
  const router = useRouter();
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
      onDone={() => router.refresh()}
    />
  );
}
