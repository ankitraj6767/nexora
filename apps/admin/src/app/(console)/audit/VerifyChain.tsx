'use client';

import { useState, useTransition } from 'react';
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
 * <h2>`headProtected` is rendered even on a pass</h2>
 * A green result proves no row was altered or removed *in place* without rewriting every later row in its
 * shard. It does not prove rows were not removed from the *end* of a shard, because the chain has no head
 * known independently of the database being checked. Showing "intact" alone would report a stronger claim
 * than the server made, which on a tamper-evidence surface is the one mistake worth avoiding.
 */
export function VerifyChain() {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ChainVerification | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="p-16">
      <button
        type="button"
        className="nx-btn-secondary"
        disabled={pending}
        onClick={() => {
          setError(null);
          setResult(null);
          startTransition(async () => {
            const outcome = await verifyChain();
            if ('error' in outcome) {
              setError(outcome.error);
            } else {
              setResult(outcome.verification);
            }
          });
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
              result.intact
                ? 'rounded-md bg-success-subtle px-12 py-8 text-sm text-success'
                : 'rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger'
            }
          >
            {result.intact
              ? `No tampering detected. ${result.rowsChecked} row(s) across ${result.shardsChecked} shard(s) chain correctly.`
              : `The chain is broken in ${result.breaks.length} place(s). This is either tampering or a defect in the audit writer — escalate it.`}
          </p>

          {/*
            A verification that checked nothing is not a pass, and it looks exactly like one. Called out
            because an empty window is easy to produce by accident.
          */}
          {result.rowsChecked === 0 ? (
            <p className="rounded-md bg-warning-subtle px-12 py-8 text-sm text-warning">
              Nothing was checked, so this result means nothing. There are no audit rows in range.
            </p>
          ) : null}

          <p className="rounded-md border border-border bg-surface-sunken px-12 py-8 text-xs text-text-muted">
            {result.headProtected
              ? 'The chain head is anchored outside this database, so truncation would be detected.'
              : 'The chain head is not anchored outside this database, so rows removed from the end of a shard would not be detected. That needs the off-account archive, which does not exist yet.'}
          </p>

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
                {result.breaks.map((entry) => (
                  <tr key={`${entry.shardKey}-${entry.sequenceNo}`}>
                    <td className="nx-num">{entry.shardKey}</td>
                    <td className="nx-num">{entry.sequenceNo}</td>
                    <td title={entry.eventId} className="nx-num">
                      {shortId(entry.eventId)}
                    </td>
                    <td>{timestamp(entry.occurredAt)}</td>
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
