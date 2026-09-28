'use client';

import { useRouter } from 'next/navigation';
import { humanise } from '@/lib/format';
import { NOTE_MIN, REASON_MAX } from '@/lib/limits';
import type { SecuritySignal } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { triageSignal } from './actions';

/**
 * Acknowledge or dismiss one signal.
 *
 * Only offered the transitions that change something: an acknowledged signal can still be dismissed and a
 * dismissed one re-acknowledged, but asking for the state it is already in is a no-op the server would
 * answer without effect.
 */
export function SignalTriage({ signal }: { signal: SecuritySignal }) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const label = humanise(signal.type);

  return (
    <div className="grid gap-16 md:grid-cols-2">
      {signal.status !== 'ACKNOWLEDGED' ? (
        <NoteAction
          label="Acknowledge"
          title={`Acknowledge this ${label.toLowerCase()} signal?`}
          confirmLabel="Acknowledge"
          tone="primary"
          noteLabel="What is being done"
          minLength={NOTE_MIN}
          maxLength={REASON_MAX}
          consequence={
            <p>Marks it as real and being handled. It keeps counting towards the score.</p>
          }
          run={(note) => triageSignal(signal.id, 'acknowledge', note)}
          onDone={refresh}
        />
      ) : null}
      {signal.status !== 'DISMISSED' ? (
        <NoteAction
          label="Dismiss"
          title={`Dismiss this ${label.toLowerCase()} signal?`}
          confirmLabel="Dismiss"
          tone="secondary"
          noteLabel="Why it is not abuse"
          minLength={NOTE_MIN}
          maxLength={REASON_MAX}
          consequence={
            <p>
              It stays on the record but stops counting towards the account&rsquo;s risk score from
              the next recompute.
            </p>
          }
          run={(note) => triageSignal(signal.id, 'dismiss', note)}
          onDone={refresh}
        />
      ) : null}
    </div>
  );
}
