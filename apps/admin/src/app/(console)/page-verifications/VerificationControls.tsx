'use client';

import { useRef, useState } from 'react';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import { ConfirmButton, Feedback } from '../Confirm';
import { decideVerification, type VerificationActionResult } from './actions';
import type { VerificationTarget } from './verification-receipt';

/**
 * Approve or reject one verification request.
 *
 * Nothing is preselected and both outcomes are confirmed. Approval is the consequential one — a badge is
 * what tells millions of readers "this is really them" — so it gets no less friction than rejection.
 */
export function DecideVerification({
  target,
  pageName,
}: {
  target: VerificationTarget;
  pageName: string;
}) {
  const [note, setNote] = useState('');
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<VerificationActionResult | null>(null);
  const [pending, setPending] = useState(false);
  const gate = useRef(false);
  const requestId = target.requestId;
  const [done, setDone] = useState(false);
  const justified = justification.trim().length >= JUSTIFICATION_MIN;

  if (done || result?.check) {
    return (
      <div className="space-y-8">
        <Feedback result={result} />
        {result?.check ? (
          <div className="space-y-4 text-xs text-text-muted">
            <p>Unconfirmed requester-facing note: {note || '(none)'}</p>
            <p>Internal audit justification: {justification}</p>
          </div>
        ) : null}
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {done ? 'Refresh queue' : 'Check current queue'}
        </button>
      </div>
    );
  }

  const decide = async (approve: boolean) => {
    if (gate.current) return;
    gate.current = true;
    setPending(true);
    setResult(null);
    let outcome: VerificationActionResult;
    try {
      outcome = await decideVerification(target, approve, note, justification);
    } catch {
      outcome = {
        error:
          'The verification decision could not be confirmed. Check the current queue before making another decision.',
        check: true,
      };
    }
    setResult(outcome);
    setPending(false);
    if (outcome.decided) setDone(true);
    else if (!outcome.check) gate.current = false;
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
          disabled={pending}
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
          disabled={pending}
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
          disabled={pending || !justified}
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
          disabled={pending || !justified || note.trim().length === 0}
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
