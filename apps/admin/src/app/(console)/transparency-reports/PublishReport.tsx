'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { ConfirmButton, Feedback } from '../Confirm';
import { publishReport } from './actions';

/**
 * Publishes a draft.
 *
 * There is no unpublish route: once public, a report is a statement made on a date, and it stays. So the
 * dialogue says exactly that — who will be able to read it, that it cannot be withdrawn or edited, and
 * which period it covers — rather than asking "are you sure?".
 */
export function PublishReport({ id, period }: { id: string; period: string }) {
  const router = useRouter();
  const [result, setResult] = useState<ActionResult | null>(null);

  return (
    <div className="space-y-8">
      <Feedback result={result} />
      <ConfirmButton
        label="Publish report"
        title={`Publish the report for ${period}?`}
        confirmLabel="Publish permanently"
        pendingLabel="Publishing…"
        onConfirm={async () => {
          setResult(null);
          const outcome = await publishReport(id);
          setResult(outcome);
          if (outcome.success) {
            router.refresh();
          }
        }}
      >
        <p>
          It becomes <strong>public</strong>: anyone can read it through the public transparency
          listing, signed in or not. Staff identities are not included.
        </p>
        <p>
          This <strong>cannot be undone</strong>. A published report cannot be withdrawn, edited or
          regenerated in place; a correction means generating and publishing a new report.
        </p>
      </ConfirmButton>
    </div>
  );
}
