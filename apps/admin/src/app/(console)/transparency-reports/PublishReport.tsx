'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { ConfirmButton, Feedback } from '../Confirm';
import { publishReport, readReport } from './actions';
import type { TransparencyReport } from '@/lib/types';

/**
 * Publishes a draft.
 *
 * There is no unpublish route: once public, a report is a statement made on a date, and it stays. So the
 * dialogue says exactly that — who will be able to read it, that it cannot be withdrawn or edited, and
 * which period it covers — rather than asking "are you sure?".
 */
export function PublishReport({ report, period }: { report: TransparencyReport; period: string }) {
  const router = useRouter();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [current, setCurrent] = useState(report);
  const inFlight = useRef(false);
  const locked = useRef(false);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const readCurrent = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await readReport(current);
      if (!response.report) {
        setResult({ error: response.error ?? 'The current report could not be read.' });
        return;
      }
      setCurrent(response.report);
      if (response.report.status === 'PUBLISHED') {
        setResult({
          success:
            'The current report is published and its public snapshot was read. This does not attribute the earlier action.',
        });
        router.refresh();
        return;
      }
      locked.current = false;
      setBlocked(false);
      setResult({ success: 'Current draft read. Review the report before deciding again.' });
    } catch {
      setResult({ error: 'The current report could not be read. Try the read again.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <Feedback result={result} />
      {blocked ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={busy}
          onClick={() => void readCurrent()}
        >
          Read current report
        </button>
      ) : null}
      <ConfirmButton
        label="Publish report"
        title={`Publish the report for ${period}?`}
        confirmLabel="Publish permanently"
        pendingLabel="Publishing…"
        disabled={blocked || busy || current.status !== 'DRAFT'}
        onConfirm={async () => {
          if (locked.current || inFlight.current) return;
          inFlight.current = true;
          setBusy(true);
          setResult(null);
          try {
            const outcome = await publishReport(current);
            setResult(outcome);
            if (outcome.check || outcome.success) {
              locked.current = true;
              setBlocked(true);
            }
            if (outcome.success && outcome.report?.status === 'PUBLISHED') {
              setCurrent(outcome.report);
              router.refresh();
            }
          } catch {
            locked.current = true;
            setBlocked(true);
            setResult({
              error:
                'The publication could not be confirmed. Read the current report before another decision.',
            });
          } finally {
            inFlight.current = false;
            setBusy(false);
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
