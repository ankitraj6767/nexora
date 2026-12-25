'use client';

import { useRef, useState } from 'react';
import { humanise } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { DataRequest } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import {
  cancelDataRequest,
  expediteDataRequest,
  rerunDataRequest,
  type DataRequestActionResult,
} from './actions';
import { eligible } from './request-receipt';

/**
 * The transitions the server says this request allows.
 *
 * `canCancel`, `canExpedite` and `canRerun` are computed by `DataRequestAdminService` from the request's
 * type and state, so each control is offered exactly when it would be accepted — a deletion never shows
 * Cancel, because only the account holder may withdraw one.
 */
export function RequestControls({ request }: { request: DataRequest }) {
  const [blocked, setBlocked] = useState(false);
  const inFlight = useRef(false);
  const locked = useRef(false);
  const run = async (
    action: () => Promise<DataRequestActionResult>,
  ): Promise<DataRequestActionResult> => {
    if (locked.current || inFlight.current)
      return { error: 'Refresh the request before another action.' };
    inFlight.current = true;
    let outcome: DataRequestActionResult;
    try {
      outcome = await action();
    } catch {
      outcome = {
        check: true,
        error:
          'The action could not be confirmed. Refresh the current request before taking another action.',
      };
    } finally {
      inFlight.current = false;
    }
    if (outcome.check || outcome.success) {
      locked.current = true;
      setBlocked(true);
    }
    return outcome;
  };
  const kind = humanise(request.type).toLowerCase();

  if (
    !eligible(request, 'cancel') &&
    !eligible(request, 'expedite') &&
    !eligible(request, 'rerun')
  ) {
    return (
      <p className="text-xs text-text-muted">
        No staff action applies to a {kind} request that is {humanise(request.status).toLowerCase()}
        .
      </p>
    );
  }

  return (
    <div className="space-y-12">
      {blocked ? (
        <button
          type="button"
          className="nx-btn nx-btn-secondary"
          onClick={() => window.location.reload()}
        >
          Refresh current request
        </button>
      ) : null}
      <div className="grid gap-16 md:grid-cols-3">
        {eligible(request, 'cancel') ? (
          <NoteAction
            label="Cancel export"
            title="Cancel this export?"
            confirmLabel="Cancel export"
            tone="danger"
            noteLabel="Why"
            minLength={JUSTIFICATION_MIN}
            maxLength={REASON_MAX}
            consequence={
              <p>
                The export has not started and will not be produced. The account holder can ask
                again.
              </p>
            }
            disabled={blocked}
            run={(note) => run(() => cancelDataRequest(request, note))}
          />
        ) : null}
        {eligible(request, 'expedite') ? (
          <NoteAction
            label="End grace period now"
            title="Expedite this deletion?"
            confirmLabel="Delete now"
            tone="danger"
            stepUp
            noteLabel="The account holder's request, and how it was verified"
            hint="Only at the account holder's own request. Needs a fresh second factor."
            minLength={JUSTIFICATION_MIN}
            maxLength={REASON_MAX}
            consequence={
              <p>
                The grace period
                {request.graceEndsAt
                  ? ` (due to end ${new Date(request.graceEndsAt).toLocaleString()})`
                  : ''}{' '}
                ends now and the account&rsquo;s data is erased on the next worker pass. This cannot
                be reversed.
              </p>
            }
            disabled={blocked}
            run={(note) => run(() => expediteDataRequest(request, note))}
          />
        ) : null}
        {eligible(request, 'rerun') ? (
          <NoteAction
            label="Re-run"
            title="Re-run this request?"
            confirmLabel="Queue again"
            tone="primary"
            noteLabel="What changed"
            minLength={JUSTIFICATION_MIN}
            maxLength={REASON_MAX}
            consequence={
              <p>The {kind} request goes back in the worker&rsquo;s queue from the start.</p>
            }
            disabled={blocked}
            run={(note) => run(() => rerunDataRequest(request, note))}
          />
        ) : null}
      </div>
    </div>
  );
}
