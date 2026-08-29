'use client';

import { useState, useTransition } from 'react';
import { unblock } from '../../graph-actions';

/**
 * Unblocks one account.
 *
 * <h2>Confirmed, because the consequence is not obvious</h2>
 * Unblocking is technically reversible — you can block again immediately — but the reason for confirming
 * is different: people block to get away from someone, and an accidental unblock restores that person's
 * ability to see and contact them straight away. The confirmation exists for the mis-tap, not for the
 * irreversibility.
 *
 * The copy states what unblocking does *not* do, because the intuition is usually wrong: blocking
 * destroys follow edges in both directions and unblocking does not bring them back.
 */
export function UnblockButton({ targetId, handle }: { targetId: string; handle?: string }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [isPending, startTransition] = useTransition();

  if (done) {
    return (
      <p aria-live="polite" className="text-xs text-text-muted">
        Unblocked
      </p>
    );
  }

  if (confirming) {
    return (
      <div className="flex flex-col items-end gap-4">
        <p aria-live="polite" className="max-w-56 text-right text-xs text-text">
          Unblock? They will be able to see your public posts and contact you again.
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            Keep blocked
          </button>
          <button
            type="button"
            onClick={() =>
              startTransition(async () => {
                setError(null);
                const result = await unblock(targetId, handle);
                if (result.ok) {
                  setDone(true);
                } else {
                  setError(result.error ?? 'We could not unblock that account.');
                  setConfirming(false);
                }
              })
            }
            disabled={isPending}
            className="nx-btn-secondary px-12 text-xs"
          >
            <span aria-live="polite">{isPending ? 'Unblocking…' : 'Unblock'}</span>
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="nx-btn-secondary px-12 text-xs"
      >
        Unblock
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
