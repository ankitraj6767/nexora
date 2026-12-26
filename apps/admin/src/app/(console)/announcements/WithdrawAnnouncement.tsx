'use client';

import { useRef, useState } from 'react';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { Announcement } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { readAnnouncement, withdrawAnnouncement, type AnnouncementActionResult } from './actions';

/** One explicitly confirmed, audited terminal withdrawal. Unknown receipts require readback. */
export function WithdrawAnnouncement({
  item,
  onCurrent,
}: {
  item: Announcement;
  onCurrent?: (snapshot: Announcement) => void;
}) {
  const [reviewed, setReviewed] = useState<{ source: Announcement; snapshot: Announcement } | null>(
    null,
  );
  const current = reviewed?.source === item ? reviewed.snapshot : item;
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState('');
  const inFlight = useRef(false);
  const locked = useRef(false);
  const readCurrent = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await readAnnouncement(current);
      if (!result.announcement) {
        setReview(result.error ?? 'The current announcement could not be read.');
        return;
      }
      setReviewed({ source: item, snapshot: result.announcement });
      onCurrent?.(result.announcement);
      if (result.announcement.status === 'WITHDRAWN') {
        setReview(
          'The current announcement is withdrawn. This does not prove who completed the earlier action.',
        );
        return;
      }
      setReview('Current announcement read. Review its title and status before deciding.');
      locked.current = false;
      setBlocked(false);
    } catch {
      setReview('The current announcement could not be read. Try the read again.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      {review ? (
        <p role="status" className="text-xs text-text-muted">
          {review} Current: {current.title} · {current.status} · {current.severity} ·{' '}
          {current.target.platforms.join(', ') || 'every platform'} ·{' '}
          {current.target.countries.join(', ') || 'every country'} ·{' '}
          {current.target.locales.join(', ') || 'every language'}
        </p>
      ) : null}
      {blocked ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={busy}
          onClick={() => void readCurrent()}
        >
          Read current announcement
        </button>
      ) : null}
      <NoteAction
        label="Withdraw"
        title={`Withdraw “${current.title}”?`}
        confirmLabel="Withdraw"
        noteLabel="Why it is being withdrawn"
        hint="Recorded on the audit row. A withdrawn announcement cannot be edited or restored — publish a new one instead."
        minLength={JUSTIFICATION_MIN}
        maxLength={REASON_MAX}
        pendingLabel="Withdrawing…"
        disabled={blocked || busy || current.status === 'WITHDRAWN'}
        consequence={<p>It stops showing on every client on their next fetch, for every viewer.</p>}
        run={async (note) => {
          if (inFlight.current || locked.current)
            return { error: 'Read the current announcement before another decision.' };
          inFlight.current = true;
          setBusy(true);
          let result: AnnouncementActionResult;
          try {
            result = await withdrawAnnouncement(current, note);
          } catch {
            result = {
              check: true,
              error:
                'The withdrawal could not be confirmed. Read the current announcement before another decision.',
            };
          } finally {
            inFlight.current = false;
            setBusy(false);
          }
          if (result.check || result.success) {
            locked.current = true;
            setBlocked(true);
          }
          return result;
        }}
        onDone={() => {
          if (
            window.location.pathname.toLowerCase() === `/announcements/${current.id.toLowerCase()}`
          ) {
            window.location.reload();
          }
        }}
      />
    </>
  );
}
