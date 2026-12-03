'use client';

import { useState } from 'react';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import { ConfirmButton, Feedback } from '../Confirm';
import { decideVerification } from './actions';

/**
 * Approve or reject one verification request.
 *
 * Nothing is preselected and both outcomes are confirmed. Approval is the consequential one — a badge is
 * what tells millions of readers "this is really them" — so it gets no less friction than rejection.
 */
export function DecideVerification({
  requestId,
  pageName,
}: {
  requestId: string;
  pageName: string;
}) {
  const [note, setNote] = useState('');
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [done, setDone] = useState(false);
  const justified = justification.trim().length >= JUSTIFICATION_MIN;

  if (done) {
    return <Feedback result={result} />;
  }

  const decide = async (approve: boolean) => {
    setResult(null);
    const outcome = await decideVerification(requestId, approve, note, justification);
    setResult(outcome);
    if (outcome.decided) {
      setDone(true);
    }
  };

  return (
    <div className="space-y-12">
      <Feedback result={result} />
      <div>
        <label htmlFor={`vnote-${requestId}`} className="nx-label">
          Note to the page <span className="font-normal text-text-muted">(required to reject)</span>
        </label>
        <textarea
          id={`vnote-${requestId}`}
          className="nx-input"
          rows={2}
          maxLength={1000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <p className="mt-4 text-xs text-text-subtle">
          The page&rsquo;s admins read this. Say what they would need to change.
        </p>
      </div>
      <div>
        <label htmlFor={`vjust-${requestId}`} className="nx-label">
          Audit justification (at least {JUSTIFICATION_MIN} characters)
        </label>
        <textarea
          id={`vjust-${requestId}`}
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          value={justification}
          onChange={(event) => setJustification(event.target.value)}
        />
        <p className="mt-4 text-xs text-text-subtle">Internal. Recorded on the audit row.</p>
      </div>
      <div className="flex flex-wrap gap-8">
        <ConfirmButton
          label="Approve"
          tone="primary"
          title={`Verify ${pageName}?`}
          confirmLabel="Approve and badge"
          pendingLabel="Approving…"
          disabled={!justified}
          onConfirm={() => decide(true)}
        >
          <p>
            {pageName} is shown as verified everywhere it appears. That tells readers the page is
            who it says it is.
          </p>
        </ConfirmButton>
        <ConfirmButton
          label="Reject"
          tone="danger"
          title={`Reject ${pageName}'s request?`}
          confirmLabel="Reject"
          pendingLabel="Rejecting…"
          disabled={!justified || note.trim().length === 0}
          onConfirm={() => decide(false)}
        >
          <p>The page&rsquo;s admins see this note and may resubmit:</p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            {note.trim()}
          </p>
        </ConfirmButton>
      </div>
    </div>
  );
}
