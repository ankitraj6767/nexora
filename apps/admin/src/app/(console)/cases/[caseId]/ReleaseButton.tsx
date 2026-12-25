'use client';

import { useState, useTransition } from 'react';
import { releaseCase, type ReleaseState } from '../../queues/actions';

/**
 * Puts a claimed case back in the queue.
 *
 * Shown only when the case is assigned to this reviewer, because releasing somebody else's claim is a
 * reassignment and needs `moderation:case:reassign` — a different permission and a different screen.
 *
 * No confirmation dialogue. Releasing is the reversible direction: the case returns to the queue and can
 * be claimed again, including by the same person. A confirmation here would add friction to the safe
 * action while the decision form — the irreversible one — is a single submit, which is the wrong way
 * round.
 */
export function ReleaseButton({ caseId }: { caseId: string }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ReleaseState | null>(null);

  return (
    <div className="flex flex-col items-end gap-8">
      <button
        type="button"
        className="nx-btn-secondary"
        disabled={pending || result?.checkClaim}
        onClick={() => {
          setResult(null);
          startTransition(async () => {
            setResult(await releaseCase(caseId));
          });
        }}
      >
        {pending ? 'Releasing…' : 'Release claim'}
      </button>
      {result ? (
        <p role="alert" className="max-w-xs text-right text-xs text-danger">
          {result.error}
        </p>
      ) : null}
      {result?.checkClaim ? (
        <button type="button" className="nx-btn-ghost" onClick={() => window.location.reload()}>
          Reload case
        </button>
      ) : null}
    </div>
  );
}
