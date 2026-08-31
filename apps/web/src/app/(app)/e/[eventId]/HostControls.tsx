'use client';

import { useState, useTransition } from 'react';
import type { EventView } from '@/lib/types';
import { cancelEvent } from '../../events/event-actions';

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
 * <h2>What is deliberately absent</h2>
 * Editing, inviting and co-host management. All three have working endpoints and server actions, and each needs
 * a surface this component is the wrong shape for: editing needs the create form in an update mode with the
 * `relocate` flag wired to the venue fields, and inviting needs a people picker that can search the caller's
 * graph. Shipping a button that opens nothing would be the fake affordance brief §69 rules out, so they are
 * absent and recorded in TODO.md. The actions exist so the surfaces are a UI change rather than a stack change.
 */
export function HostControls({ event }: { event: EventView }) {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Nothing to do on an event that is already closed. Cancelling twice is a server-side no-op, but offering the
  // control again would suggest there is something left to undo.
  if (event.state !== 'SCHEDULED') {
    return null;
  }

  return (
    <section aria-labelledby="host-heading" className="nx-card space-y-12 p-16">
      <h2 id="host-heading" className="text-base font-semibold text-text">
        You host this event
      </h2>

      {!confirming ? (
        <>
          <p className="text-xs text-text-muted">
            Cancelling keeps the event visible with your reason, so everyone who answered finds out.
            Reminders that have not been sent are dropped.
          </p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
            className="nx-btn-danger"
          >
            Cancel this event
          </button>
        </>
      ) : (
        <div className="space-y-8">
          <label htmlFor="cancel-reason" className="nx-label">
            Why is it cancelled?
          </label>
          <textarea
            id="cancel-reason"
            value={reason}
            onChange={(input) => setReason(input.target.value)}
            rows={3}
            maxLength={500}
            required
            placeholder="The venue fell through."
            aria-describedby="cancel-reason-hint"
            className="nx-input resize-none"
          />
          <p id="cancel-reason-hint" className="text-2xs text-text-subtle">
            Everyone who answered sees this. It cannot be changed afterwards.
          </p>

          <div className="flex flex-wrap items-center gap-8">
            <button
              type="button"
              disabled={isPending || reason.trim() === ''}
              onClick={() => {
                setError(null);
                startTransition(async () => {
                  const result = await cancelEvent(event.id, reason);
                  if (result.ok) {
                    // No local state change and no redirect: the action revalidated this path, so the server
                    // re-renders the page as cancelled — including withdrawing the RSVP controls, which this
                    // component cannot do from here and should not try to.
                    setConfirming(false);
                  } else {
                    setError(result.error ?? 'We could not cancel that event.');
                  }
                });
              }}
              className="nx-btn-danger"
            >
              {isPending ? 'Cancelling…' : 'Cancel the event'}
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
              Keep it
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
