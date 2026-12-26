'use client';

import { useRef, useState } from 'react';
import { humanise } from '@/lib/format';
import type { ActionResult } from '@/lib/action-result';
import { ConfirmButton, Feedback } from '../Confirm';
import { confirmDecision } from './actions';

/**
 * The second approver's control on one severe decision.
 *
 * Severe decisions are recorded first; enforcement waits for independent approval. The dialogue says
 * exactly what confirming authorizes, without promising a decision is irreversible.
 */
export function ConfirmDecision({
  decisionId,
  action,
  policyRule,
}: {
  decisionId: string;
  action: string;
  policyRule: string;
}) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const writing = useRef(false);

  if (result?.success || result?.code === 'CONFLICT' || result?.actionUnconfirmed) {
    return (
      <div className="flex flex-col items-end gap-8">
        <Feedback result={result} />
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          Refresh confirmation queue
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-8">
      <ConfirmButton
        label="Confirm"
        tone="primary"
        title={`Confirm ${humanise(action).toLowerCase()} as second approver?`}
        confirmLabel="Confirm decision"
        pendingLabel="Confirming…"
        onConfirm={async () => {
          if (writing.current) return;
          writing.current = true;
          setResult(null);
          try {
            const receipt = await confirmDecision(decisionId);
            if (!receipt.success && !receipt.error) throw new Error('Missing confirmation receipt');
            setResult(receipt);
            if (!receipt.success && !receipt.actionUnconfirmed && receipt.code !== 'CONFLICT')
              writing.current = false;
          } catch {
            setResult({
              actionUnconfirmed: true,
              error:
                'We could not confirm the decision approval. Refresh the confirmation queue and review the case before trying again.',
            });
          }
        }}
      >
        <p>
          Enforcement is deferred until a second reviewer confirms. Confirming authorizes
          enforcement if the decision is still eligible; an appeal may still reverse it. Read the
          case first. The rule cited was <code>{policyRule}</code>.
        </p>
        <p>You cannot confirm a decision you made, or one about your own account.</p>
      </ConfirmButton>
      {result ? <Feedback result={result} /> : null}
    </div>
  );
}
