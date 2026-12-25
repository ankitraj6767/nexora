'use client';

import { useRef, useState } from 'react';
import { humanise } from '@/lib/format';
import { NOTE_MIN, REASON_MAX } from '@/lib/limits';
import type { Approval } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { approveRequest, cancelRequest, rejectRequest, type ApprovalActionResult } from './actions';
import { permittedActor } from './approval-receipt';

function what(approval: Approval): string {
  return approval.action === 'ROLE_GRANT'
    ? `grant ${humanise(approval.role)} to ${approval.targetUserId}`
    : `ban ${approval.targetUserId}`;
}

/**
 * The decision controls on one pending request.
 *
 * `mine` is decided by comparing the requester id with the signed-in account's id — an identity fact,
 * not an inferred role. The requester sees only Cancel (the server refuses them approve and reject), and
 * everybody else sees Approve and Reject; whether they hold `admin:approval:grant` and the action's own
 * permission is the server's answer.
 */
export function ApprovalControls({ approval, actor }: { approval: Approval; actor: string }) {
  const mine = approval.requesterId === actor;
  const [blocked, setBlocked] = useState(false);
  const locked = useRef(false);
  const inFlight = useRef(false);
  const run = async (
    action: () => Promise<ApprovalActionResult>,
  ): Promise<ApprovalActionResult> => {
    if (locked.current || inFlight.current)
      return { error: 'Refresh the request before another action.' };
    inFlight.current = true;
    let outcome: ApprovalActionResult;
    try {
      outcome = await action();
    } catch {
      outcome = {
        check: true,
        error: 'The approval action could not be confirmed. Refresh before another action.',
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
  const refresh = blocked ? (
    <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
      Refresh current requests
    </button>
  ) : null;

  if (mine) {
    return (
      <div className="space-y-12">
        {refresh}
        <NoteAction
          label="Cancel my request"
          title="Cancel this request?"
          confirmLabel="Cancel request"
          tone="secondary"
          noteLabel="Why you are withdrawing it"
          minLength={NOTE_MIN}
          maxLength={REASON_MAX}
          consequence={<p>The request to {what(approval)} is withdrawn. Nothing is changed.</p>}
          disabled={blocked || !permittedActor(approval, actor, 'cancel')}
          run={(note) => run(() => cancelRequest(approval, actor, note))}
        />
      </div>
    );
  }

  return (
    <div className="space-y-12">
      {refresh}
      <div className="grid gap-16 md:grid-cols-2">
        <NoteAction
          label="Approve"
          title={`Approve: ${what(approval)}?`}
          confirmLabel="Approve and carry out"
          tone="danger"
          stepUp
          noteLabel="Approval note"
          hint="Approving carries the action out immediately, in the same transaction, and needs a fresh second factor."
          minLength={NOTE_MIN}
          maxLength={REASON_MAX}
          pendingLabel="Approving…"
          consequence={
            <>
              <p>
                You are the second person. Approving will <strong>{what(approval)}</strong> now, and
                the audit row names both of you.
              </p>
              <p className="whitespace-pre-wrap text-xs">Their reason: {approval.justification}</p>
            </>
          }
          disabled={blocked || !permittedActor(approval, actor, 'approve')}
          run={(note) => run(() => approveRequest(approval, actor, note))}
        />
        <NoteAction
          label="Reject"
          title="Reject this request?"
          confirmLabel="Reject"
          tone="secondary"
          noteLabel="Why it is rejected"
          minLength={NOTE_MIN}
          maxLength={REASON_MAX}
          pendingLabel="Rejecting…"
          consequence={<p>Nothing is changed, and the requester can see your note.</p>}
          disabled={blocked || !permittedActor(approval, actor, 'reject')}
          run={(note) => run(() => rejectRequest(approval, actor, note))}
        />
      </div>
    </div>
  );
}
