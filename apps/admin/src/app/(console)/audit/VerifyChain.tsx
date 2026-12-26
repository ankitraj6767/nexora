'use client';

import { useRef, useState } from 'react';
import { shortId, timestamp } from '@/lib/format';
import type { ChainVerification } from '@/lib/types';
import { verifyChain } from './actions';

/**
 * Runs the audit chain verifier.
 *
 * A button rather than something the page does on load. With no window the verifier walks every row in
 * every shard and recomputes a SHA-256 per row, so running it on every page view would make the audit
 * screen expensive to open — and the server exposes it as a `POST` for exactly that reason.
 *
 * The independently checked sealed prefix and unsealed tail are reported separately. A chain
 * with no examined rows is not a pass, and a ledger-only check is not independent archive evidence.
 */
export function VerifyChain() {
  const gate = useRef(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ChainVerification | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="p-16">
      <button
        type="button"
        className="nx-btn-secondary"
        disabled={pending}
        onClick={() => {
          if (gate.current) return;
          gate.current = true;
          setPending(true);
          setError(null);
          setResult(null);
          void (async () => {
            try {
              const outcome = await verifyChain();
              if ('error' in outcome) setError(outcome.error);
              else setResult(outcome.verification);
            } catch {
              setError(
                'Audit verification could not be confirmed. No integrity conclusion can be made.',
              );
            } finally {
              gate.current = false;
              setPending(false);
            }
          })();
        }}
      >
        {pending ? 'Verifying…' : 'Verify the chain'}
      </button>

      <p className="mt-8 text-xs text-text-subtle">
        Walks every shard and recomputes each row hash from its predecessor. Expensive, so it runs
        on demand.
      </p>

      {error ? (
        <p
          role="alert"
          className="mt-16 rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger"
        >
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="mt-16 space-y-12" aria-live="polite">
          <p
            className={
              result.intact && result.rowsChecked === 0
                ? 'rounded-md bg-warning-subtle px-12 py-8 text-sm text-warning'
                : result.intact
                  ? 'rounded-md bg-success-subtle px-12 py-8 text-sm text-success'
                  : 'rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger'
            }
          >
            {result.intact && result.rowsChecked === 0
              ? 'No audit rows were checked. No row-integrity conclusion can be made.'
              : result.intact
                ? `No tampering detected. ${result.rowsChecked} row(s) across ${result.shardsChecked} shard(s) chain correctly.`
                : `The chain is broken in ${result.breaks.length} place(s). This is either tampering or a defect in the audit writer — escalate it.`}
          </p>

          <p className="rounded-md border border-border bg-surface-sunken px-12 py-8 text-xs text-text-muted">
            {result.headProtected
              ? 'The chain head is anchored outside this database up to its independently cross-checked sealed tips. Rows after the latest seal are not protected against end-truncation.'
              : result.archiveEnabled
                ? result.archiveCrossChecked
                  ? 'The chain head is not anchored outside this database by this verification. The archive was cross-checked, but complete sealed-tip protection was not established.'
                  : 'The chain head is not anchored outside this database by this verification. An archive is configured, but not every shard was independently cross-checked. The seal ledger alone cannot prove end-truncation protection.'
                : 'The chain head is not anchored outside this database. The archive is not configured here. This verification cannot establish independently anchored end-truncation protection.'}
          </p>

          {result.seals.length > 0 ? (
            <section aria-label="Archive seal evidence" className="space-y-8">
              <h3 className="text-sm font-semibold">Archive seal evidence</h3>
              <table className="nx-table">
                <thead>
                  <tr>
                    <th scope="col">Shard</th>
                    <th scope="col">Seal status</th>
                    <th scope="col">Checked seals</th>
                    <th scope="col">Last sealed sequence</th>
                    <th scope="col">Database tip</th>
                    <th scope="col">Unsealed rows</th>
                    <th scope="col">Archive compared</th>
                  </tr>
                </thead>
                <tbody>
                  {result.seals.map((seal) => (
                    <tr key={seal.shardKey}>
                      <td className="nx-num">{seal.shardKey}</td>
                      <td>
                        {seal.status}
                        <p className="text-xs text-text-muted">{seal.detail}</p>
                      </td>
                      <td className="nx-num">{seal.sealsChecked}</td>
                      <td className="nx-num">{seal.lastSealedSeq}</td>
                      <td className="nx-num">{seal.dbTipSeq}</td>
                      <td className="nx-num">{seal.unsealedRows}</td>
                      <td>{seal.archiveChecked ? 'Compared' : 'Not compared'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}

          {result.breaks.length > 0 ? (
            <table className="nx-table">
              <thead>
                <tr>
                  <th scope="col">Shard</th>
                  <th scope="col">Sequence</th>
                  <th scope="col">Row</th>
                  <th scope="col">Occurred</th>
                  <th scope="col">What is wrong</th>
                </tr>
              </thead>
              <tbody>
                {result.breaks.map((entry, index) => (
                  <tr key={`${entry.shardKey}-${entry.sequenceNo}-${index}`}>
                    <td className="nx-num">{entry.shardKey}</td>
                    <td className="nx-num">{entry.sequenceNo}</td>
                    <td title={entry.eventId} className="nx-num">
                      {entry.eventId ? shortId(entry.eventId) : 'Seal finding'}
                    </td>
                    <td>{entry.occurredAt ? timestamp(entry.occurredAt) : 'Not an event'}</td>
                    <td>{entry.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
