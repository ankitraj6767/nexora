'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { EventView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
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
export function HostControls({ event, viewerId }: { event: EventView; viewerId: string }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const lock = useRef(false);
  const terminal = useRef(false);
  const mounted = useRef(false);
  const retired = useRef(false);
  const initial = useRef(JSON.stringify([viewerId, event.id, event.hostId]));
  const activeViewer = useReactionViewer();
  if (
    activeViewer !== viewerId ||
    initial.current !== JSON.stringify([viewerId, event.id, event.hostId]) ||
    event.canManage !== true
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const [confirmed, setConfirmed] = useState<{ eventId: string; href: string } | null>(null);
  const recovered = useRef<typeof confirmed>(null);

  useEffect(() => {
    // Normally the action's revalidated server view is committed with its result. If that view
    // remains scheduled, reload this exact document once and let the server render the whole event
    // (including the cancellation reason and closed RSVP controls) from its current state.
    if (confirmed === null || retired.current || !mounted.current) return;
    if (
      recovered.current === confirmed ||
      event.id !== confirmed.eventId ||
      event.state !== 'SCHEDULED' ||
      window.location.href !== confirmed.href
    ) {
      return;
    }
    recovered.current = confirmed;
    try {
      window.location.reload();
    } catch {
      /* Exact cancellation remains represented. */
    }
  }, [confirmed, event.id, event.state]);

  // If current viewer or event changed, do not carry the old private reason or receipt forward.
  if (retired.current || event.state !== 'SCHEDULED') return null;
  if (confirmed?.eventId === event.id)
    return (
      <section className="nx-card p-16 space-y-8" role="status">
        <p>{t('events.cancelled')}</p>
        <a href={`/e/${event.id}`} className="nx-btn-secondary">
          {t('events.invite.reload')}
        </a>
      </section>
    );
  const frozen = isPending || unconfirmed;
  function cancel() {
    if (lock.current || terminal.current || frozen || reason.trim() === '' || retired.current)
      return;
    lock.current = true;
    setPending(true);
    setError(null);
    const href = window.location.href;
    void (async () => {
      try {
        const result = await cancelEvent(event.id, reason, viewerId, event.hostId);
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          terminal.current = true;
          setConfirming(false);
          setConfirmed({ eventId: event.id, href });
        } else if (result.unconfirmed) {
          terminal.current = true;
          setUnconfirmed(true);
          setError(t('events.host.cancelUnconfirmed'));
        } else {
          setError(result.error ?? t('events.host.cancelError'));
        }
      } catch {
        if (mounted.current && !retired.current) {
          terminal.current = true;
          setUnconfirmed(true);
          setError(t('events.host.cancelUnconfirmed'));
        }
      } finally {
        lock.current = false;
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return (
    <section aria-labelledby="host-heading" className="nx-card space-y-12 p-16">
      <div className="flex flex-wrap items-center justify-between gap-8">
        <h2 id="host-heading" className="text-base font-semibold text-text">
          {t('events.host.heading')}
        </h2>
        {!frozen ? (
          <Link href={`/e/${event.id}/edit`} className="nx-btn-secondary">
            {t('events.host.editDetails')}
          </Link>
        ) : null}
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
            readOnly={frozen}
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
              disabled={frozen || reason.trim() === ''}
              onClick={cancel}
              className="nx-btn-danger"
            >
              {isPending ? t('events.host.cancelling') : t('events.host.confirmCancel')}
            </button>
            <button
              type="button"
              disabled={frozen}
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
          {unconfirmed ? (
            <a
              href={`/e/${event.id}`}
              target="_blank"
              rel="noreferrer"
              className="nx-focusable text-sm underline"
            >
              {t('events.host.reviewCancellation')}
            </a>
          ) : null}
        </div>
      )}
    </section>
  );
}
