'use client';

import { useTransition } from 'react';
import { releaseCase } from '../../queues/actions';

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

  return (
    <button
      type="button"
      className="nx-btn-secondary"
      disabled={pending}
      onClick={() => startTransition(() => releaseCase(caseId))}
    >
      {pending ? 'Releasing…' : 'Release claim'}
    </button>
  );
}
