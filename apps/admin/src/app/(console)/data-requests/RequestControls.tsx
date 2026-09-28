'use client';

import { useRouter } from 'next/navigation';
import { humanise } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { DataRequest } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { cancelDataRequest, expediteDataRequest, rerunDataRequest } from './actions';

/**
 * The transitions the server says this request allows.
 *
 * `canCancel`, `canExpedite` and `canRerun` are computed by `DataRequestAdminService` from the request's
 * type and state, so each control is offered exactly when it would be accepted — a deletion never shows
 * Cancel, because only the account holder may withdraw one.
 */
export function RequestControls({ request }: { request: DataRequest }) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const kind = humanise(request.type).toLowerCase();

  if (!request.canCancel && !request.canExpedite && !request.canRerun) {
    return (
      <p className="text-xs text-text-muted">
        No staff action applies to a {kind} request that is {humanise(request.status).toLowerCase()}
        .
      </p>
    );
  }

  return (
    <div className="grid gap-16 md:grid-cols-3">
      {request.canCancel ? (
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
              The export has not started and will not be produced. The account holder can ask again.
            </p>
          }
          run={(note) => cancelDataRequest(request.id, note)}
          onDone={refresh}
        />
      ) : null}
      {request.canExpedite ? (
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
          run={(note) => expediteDataRequest(request.id, note)}
          onDone={refresh}
        />
      ) : null}
      {request.canRerun ? (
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
          run={(note) => rerunDataRequest(request.id, note)}
          onDone={refresh}
        />
      ) : null}
    </div>
  );
}
