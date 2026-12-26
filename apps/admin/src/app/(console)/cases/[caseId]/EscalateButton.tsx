'use client';
import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { ESCALATION_NOTE_MAX } from '@/lib/limits';
import { ConfirmButton, Feedback } from '../../Confirm';
import { escalateCase, type EscalateState } from './actions';
/**
 * Sends a held case to a more senior queue, with an optional note for the next reviewer.
 *
 * Shown only to the reviewer holding the case, because the server refuses anybody else. Confirmed,
 * unlike releasing: escalating gives up the claim *and* raises the minimum role, so the reviewer cannot
 * simply take it back — which is the point, and worth one extra click.
 *
 * The note is kept on the case as an `ESCALATION` note (the notes panel shows it with the queues), so the
 * field lives inside the confirmation, next to the consequence it explains.
 */
export function EscalateButton({ caseId }: { caseId: string }) {
  const [result, setResult] = useState<EscalateState | null>(null);
  const [note, setNote] = useState('');
  const writing = useRef(false);
  const fieldId = useId();
  const hintId = useId();
  const length = note.trim().length;
  if (result?.success || result?.checkClaim) {
    return (
      <div className="space-y-8">
        <Feedback result={result} />
        {result.checkClaim && note ? (
          <p className="whitespace-pre-wrap text-xs text-text-muted">Your note: {note}</p>
        ) : null}
        {result.checkClaim ? (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            Reload case
          </button>
        ) : null}
        <Link href="/queues" className="nx-btn-secondary">
          Back to queues
        </Link>
      </div>
    );
  }
  return (
    <div className="space-y-8">
      <Feedback result={result} />
      <ConfirmButton
        label="Escalate"
        tone="secondary"
        title="Escalate this case?"
        confirmLabel="Escalate"
        pendingLabel="Escalating…"
        onConfirm={async () => {
          if (writing.current) return;
          writing.current = true;
          setResult(null);
          try {
            const receipt = await escalateCase(caseId, note);
            if (!receipt.success && !receipt.error) throw new Error('Missing escalation receipt');
            setResult(receipt);
            if (!receipt.success && !receipt.checkClaim) writing.current = false;
          } catch {
            setResult({
              checkClaim: true,
              error:
                'We could not confirm the escalation. Reload the case and check its claim and notes before trying again.',
            });
          }
        }}
      >
        <p>
          The case leaves your claim and moves to a more senior queue: standard and low-severity
          cases go to SEV_HIGH, high and account-security cases to SEV_CRITICAL, which only senior
          moderators can take. Specialist queues keep the case where it is.
        </p>
        <p>You will not be able to decide it afterwards.</p>
        <label htmlFor={fieldId} className="nx-label">
          Note for the next reviewer (optional)
        </label>
        <textarea
          id={fieldId}
          className="nx-input"
          rows={3}
          maxLength={ESCALATION_NOTE_MAX}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          aria-describedby={hintId}
          placeholder="Why this needs more senior eyes"
        />
        <p id={hintId} className="text-xs text-text-subtle">
          Kept on the case as an escalation note, visible to everybody who can read it and never to
          the account or the reporters. Notes cannot be edited or deleted. {length}/
          {ESCALATION_NOTE_MAX}
        </p>
      </ConfirmButton>
    </div>
  );
}
