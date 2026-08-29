'use client';

import { useState, useTransition } from 'react';
import { claimNext } from './actions';

/**
 * Claims the next case in a queue.
 *
 * A client component because the "nothing to claim" outcome has to be rendered without navigating —
 * `claimNext` redirects on success and returns on a `204`, so the caller needs somewhere to put the
 * second case. A plain form would leave the reviewer on an unchanged page with no explanation.
 *
 * Disabled while in flight. Claiming twice in quick succession takes two cases out of the queue and
 * leaves the second locked to somebody who is not looking at it, which is the same as removing it.
 */
export function ClaimButton({ queueName, depth }: { queueName: string; depth: number }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        className="nx-btn-primary"
        disabled={pending || depth === 0}
        onClick={() => {
          setMessage(null);
          startTransition(async () => {
            const result = await claimNext(queueName);
            if (result?.nothingToClaim) {
              setMessage(
                'Nothing in this queue is available to you right now — it may all be claimed, or filtered by your wellbeing settings.',
              );
            } else if (result?.error) {
              setMessage(result.error);
            }
          });
        }}
      >
        {pending ? 'Claiming…' : 'Claim next'}
      </button>

      {/* aria-live so the outcome is announced. The button does not navigate on a 204, so without this
          a screen-reader user gets no feedback at all. */}
      {message ? (
        <p aria-live="polite" className="max-w-xs text-right text-xs text-text-muted">
          {message}
        </p>
      ) : null}
    </div>
  );
}
