'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { ConfirmButton, Feedback } from '../../Confirm';
import { escalateCase } from './actions';

/**
 * Sends a held case to a more senior queue.
 *
 * Shown only to the reviewer holding the case, because the server refuses anybody else. Confirmed,
 * unlike releasing: escalating gives up the claim *and* raises the minimum role, so the reviewer cannot
 * simply take it back — which is the point, and worth one extra click.
 */
export function EscalateButton({ caseId }: { caseId: string }) {
  const [result, setResult] = useState<ActionResult | null>(null);

  if (result?.success) {
    return (
      <div className="space-y-8">
        <Feedback result={result} />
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
          setResult(null);
          setResult(await escalateCase(caseId));
        }}
      >
        <p>
          The case leaves your claim and moves to a more senior queue: standard and low-severity
          cases go to SEV_HIGH, high and account-security cases to SEV_CRITICAL, which only senior
          moderators can take. Specialist queues keep the case where it is.
        </p>
        <p>
          You will not be able to decide it afterwards. There is no way to leave the next reviewer a
          note yet — the server does not keep escalation notes.
        </p>
      </ConfirmButton>
    </div>
  );
}
