'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { addCohost, removeCohost } from '@/app/(app)/events/event-actions';

/**
 * Make an attendee a co-host, or remove one. The host only — a co-host who could appoint co-hosts could dilute
 * the host's control of their own event, and the server refuses it. Offered only on rows of people who have
 * answered, because the server refuses anybody who has not (`NOT_ATTENDING`).
 *
 * `mode: 'step-down'` is the co-host's own exit, which the server allows them.
 */
export function CohostButton({
  eventId,
  userId,
  mode,
  name,
}: {
  eventId: string;
  userId: string;
  mode: 'add' | 'remove' | 'step-down';
  name: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = () => {
    setError(null);
    startTransition(async () => {
      const result =
        mode === 'add' ? await addCohost(eventId, userId) : await removeCohost(eventId, userId);
      if (!result.ok) {
        setError(result.error ?? 'That did not work.');
        return;
      }
      router.refresh();
    });
  };

  const label =
    mode === 'add' ? 'Make co-host' : mode === 'remove' ? 'Remove co-host' : 'Step down as co-host';

  return (
    <span className="flex shrink-0 flex-col items-end">
      <button
        type="button"
        className={mode === 'step-down' ? 'nx-btn-secondary' : 'nx-btn-ghost px-8 text-xs'}
        onClick={run}
        disabled={pending}
        aria-label={mode === 'step-down' ? undefined : `${label}: ${name}`}
      >
        <span aria-live="polite">{pending ? 'Saving…' : label}</span>
      </button>
      {error ? (
        <span role="alert" className="text-2xs text-danger">
          {error}
        </span>
      ) : null}
    </span>
  );
}
