'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import type { EventView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { cancelEvent } from '@/app/(app)/events/event-actions';

/**
 * Host and co-host controls.
 *
 * <h2>Cancelling is not deleting, and the copy has to say so</h2>
 * There is no delete route for an event, deliberately — an event with attendees that vanishes tells the people
 * who were going nothing. So this offers "Cancel", explains that the event stays visible with the reason
 * attached, and requires that reason. A cancellation attendees cannot understand is one they will ask about
 * individually, which is worse for the host than writing a sentence.
 *
 * <h2>Two-step, not a `confirm()`</h2>
 * The reason field *is* the confirmation. A native `confirm()` cannot collect it, and a one-tap cancel on a
 * control this destructive is a mis-tap that notifies every attendee.
 *
 * <h2>Where the other host tools live</h2>
 * Editing is its own page (`/e/[id]/edit`), inviting is the panel below this one, and co-hosts are managed from
 * the guest list — each where the information it needs is already on screen.
 */
export function HostControls({ event }: { event: EventView }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [confirmed, setConfirmed] = useState<{ eventId: string; href: string } | null>(null);
  const recovered = useRef<typeof confirmed>(null);

  useEffect(() => {
    // Normally the action's revalidated server view is committed with its result. If that view
    // remains scheduled, reload this exact document once and let the server render the whole event
    // (including the cancellation reason and closed RSVP controls) from its current state.
    if (confirmed === null) return;
    if (
      recovered.current === confirmed ||
      event.id !== confirmed.eventId ||
      event.state !== 'SCHEDULED' ||
      window.location.href !== confirmed.href
    ) {
      return;
    }
    recovered.current = confirmed;
    window.location.reload();
  }, [confirmed, event.id, event.state]);

  // Do not offer the same destructive operation after a confirmed receipt, even while reconciling.
  if (event.state !== 'SCHEDULED' || confirmed?.eventId === event.id) {
    return null;
  }

  return (
    <section aria-labelledby="host-heading" className="nx-card space-y-12 p-16">
      <div className="flex flex-wrap items-center justify-between gap-8">
        <h2 id="host-heading" className="text-base font-semibold text-text">
          {t('events.host.heading')}
        </h2>
        <Link href={`/e/${event.id}/edit`} className="nx-btn-secondary">
          {t('events.host.editDetails')}
        </Link>
      </div>

      {!confirming ? (
        <>
          <p className="text-xs text-text-muted">{t('events.host.cancelExplain')}</p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
            className="nx-btn-danger"
          >
            {t('events.host.cancelThis')}
          </button>
        </>
      ) : (
        <div className="space-y-8">
          <label htmlFor="cancel-reason" className="nx-label">
            {t('events.host.whyCancelled')}
          </label>
          <textarea
            id="cancel-reason"
            value={reason}
            onChange={(input) => setReason(input.target.value)}
            rows={3}
            maxLength={500}
            required
            placeholder={t('events.host.reasonPlaceholder')}
            aria-describedby="cancel-reason-hint"
            className="nx-input resize-none"
          />
          <p id="cancel-reason-hint" className="text-2xs text-text-subtle">
            {t('events.host.reasonHint')}
          </p>

          <div className="flex flex-wrap items-center gap-8">
            <button
              type="button"
              disabled={isPending || reason.trim() === ''}
              onClick={() => {
                setError(null);
                const href = window.location.href;
                startTransition(async () => {
                  const result = await cancelEvent(event.id, reason);
                  if (result.ok) {
                    setConfirming(false);
                    setConfirmed({ eventId: event.id, href });
                  } else {
                    setError(result.error ?? t('events.host.cancelError'));
                  }
                });
              }}
              className="nx-btn-danger"
            >
              {isPending ? t('events.host.cancelling') : t('events.host.confirmCancel')}
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={() => {
                setConfirming(false);
                setReason('');
                setError(null);
              }}
              className="nx-btn-secondary"
            >
              {t('events.host.keepIt')}
            </button>
          </div>

          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
