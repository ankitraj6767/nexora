'use client';

import { useRef, useState } from 'react';
import { humanise } from '@/lib/format';
import { NOTE_MIN, REASON_MAX } from '@/lib/limits';
import type { SecuritySignal } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { triageSignal, type TriageActionResult } from './actions';
import { targetView } from './signal-receipt';

/**
 * Acknowledge or dismiss one signal.
 *
 * Only offered the transitions that change something: an acknowledged signal can still be dismissed and a
 * dismissed one re-acknowledged, but asking for the state it is already in is a no-op the server would
 * answer without effect.
 */
export function SignalTriage({ signal }: { signal: SecuritySignal }) {
  const target = targetView(signal);
  const [blocked, setBlocked] = useState(false);
  const locked = useRef(false);
  const inFlight = useRef(false);
  const run = async (
    outcome: 'acknowledge' | 'dismiss',
    note: string,
  ): Promise<TriageActionResult> => {
    if (!target || locked.current || inFlight.current)
      return { error: 'Refresh the signal before another decision.' };
    inFlight.current = true;
    let result: TriageActionResult;
    try {
      result = await triageSignal(target, outcome, note);
    } catch {
      result = {
        check: true,
        error:
          'The triage decision could not be confirmed. Refresh the current signal before another decision.',
      };
    } finally {
      inFlight.current = false;
    }
    if (result.check || result.success) {
      locked.current = true;
      setBlocked(true);
    }
    return result;
  };
  const label = humanise(signal.type);

  return (
    <div className="space-y-12">
      {blocked ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          Refresh signal
        </button>
      ) : null}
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
              <p>
                Marks it as real and being handled.
                {signal.subjectUserId
                  ? ' It keeps counting towards the score.'
                  : ' No account is linked.'}
              </p>
            }
            disabled={blocked || !target}
            run={(note) => run('acknowledge', note)}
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
                It stays on the record.{' '}
                {signal.subjectUserId
                  ? 'It stops counting towards the account risk score from the next recompute.'
                  : 'No account is linked to this signal.'}
              </p>
            }
            disabled={blocked || !target}
            run={(note) => run('dismiss', note)}
          />
        ) : null}
      </div>
    </div>
  );
}
