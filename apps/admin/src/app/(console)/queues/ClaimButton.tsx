'use client';

import { useRef, useState, useTransition } from 'react';
import { claimNext } from './actions';

/**
 * Claims the next case in a queue.
 *
 * A client component because the "nothing to claim" outcome has to be rendered without navigating —
 * The client navigates after an exact claim receipt and stays on a `204`, so the caller needs somewhere to put the
 * second case. A plain form would leave the reviewer on an unchanged page with no explanation.
 *
 * Disabled while in flight. Claiming twice in quick succession takes two cases out of the queue and
 * leaves the second locked to somebody who is not looking at it, which is the same as removing it.
 */
export function ClaimButton({ queueName, depth }: { queueName: string; depth: number }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [checkClaim, setCheckClaim] = useState(false);
  const locked = useRef(false);

  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        className="nx-btn-primary"
        disabled={pending || checkClaim || depth === 0}
        onClick={() => {
          if (locked.current) return;
          locked.current = true;
          setMessage(null);
          startTransition(async () => {
            try {
              const result = await claimNext(queueName);
              if (result.claimed) {
                window.location.assign(
                  `/cases/${encodeURIComponent(result.claimed.caseId)}?lock=${encodeURIComponent(result.claimed.lockToken)}`,
                );
                return;
              }
              if (result.nothingToClaim) {
                setMessage(
                  'Nothing in this queue is available to you right now — it may all be claimed, or filtered by your wellbeing settings.',
                );
              } else if (result.error) {
                setMessage(result.error);
                if (result.checkClaim) {
                  setCheckClaim(true);
                  return;
                }
              } else {
                throw new Error('Missing claim receipt');
              }
              locked.current = false;
            } catch {
              setCheckClaim(true);
              setMessage(
                'We could not confirm the claim. Review your assigned cases before claiming again.',
              );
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
      {checkClaim ? (
        <a className="nx-btn-ghost" href="/queues">
          Review assigned cases
        </a>
      ) : null}
    </div>
  );
}
