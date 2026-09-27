'use client';

import { useState } from 'react';
import { humanise } from '@/lib/format';
import type { ActionResult } from '@/lib/action-result';
import { ConfirmButton, Feedback } from '../Confirm';
import { confirmDecision } from './actions';

/**
 * The second approver's control on one severe decision.
 *
 * The decision has already been applied — severe actions take effect immediately and wait for a second
 * pair of eyes — so confirming makes it final rather than making it happen. The dialogue says that,
 * because a reviewer who believes they are *approving* an action tends to confirm faster than one who
 * knows they are *ratifying* one that already landed on a person.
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

  if (result?.success) {
    return <Feedback result={result} />;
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
          setResult(null);
          setResult(await confirmDecision(decisionId));
        }}
      >
        <p>
          This decision is already in effect. Confirming makes it final and records you as the
          second approver. Read the case first — the rule cited was <code>{policyRule}</code>.
        </p>
        <p>You cannot confirm a decision you made, or one about your own account.</p>
      </ConfirmButton>
      {result ? <Feedback result={result} /> : null}
    </div>
  );
}
