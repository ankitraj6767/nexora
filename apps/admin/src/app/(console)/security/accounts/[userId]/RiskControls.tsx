'use client';

import { useId, useRef, useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import {
  APPROVAL_REASON_MIN,
  JUSTIFICATION_MIN,
  REASON_MAX,
  TRUST_OVERRIDE_MAX_DAYS,
} from '@/lib/limits';
import type { TrustLevel } from '@/lib/types';
import { ConfirmButton, Feedback } from '../../../Confirm';
import { NoteAction } from '../../../NoteAction';
import {
  clearTrustOverride,
  overrideTrust,
  recomputeRisk,
  reloadRisk,
  type RiskActionResult,
} from '../../actions';
import type { RiskTarget } from '../../risk-receipt';

const LEVELS: { level: TrustLevel; label: string }[] = [
  { level: 'TR', label: 'TR — restricted' },
  { level: 'T0', label: 'T0 — new' },
  { level: 'T1', label: 'T1' },
  { level: 'T2', label: 'T2' },
  { level: 'T3', label: 'T3 — established' },
];

/**
 * Recompute, pin and unpin an account's trust level.
 *
 * Recompute is `security:alert:triage`; pinning and unpinning are `security:trust-level:override`. The
 * server refuses pinning your own level. Pinning needs an expiry — at most 90 days — because an override
 * with no end is a permanent exception nobody reviews.
 */
export function RiskControls({ target }: { target: RiskTarget | null }) {
  const id = useId();
  const [current, setCurrent] = useState(target);
  const [recomputeResult, setRecomputeResult] = useState<ActionResult | null>(null);
  const [level, setLevel] = useState<TrustLevel>('T1');
  const [expires, setExpires] = useState('');
  const [reason, setReason] = useState('');
  const [overrideResult, setOverrideResult] = useState<ActionResult | null>(null);
  const [recomputing, setRecomputing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [review, setReview] = useState<ActionResult | null>(null);
  const [receipt, setReceipt] = useState<RiskTarget | null>(null);
  const inFlight = useRef(false);
  const locked = useRef(false);
  const run = async (action: () => Promise<RiskActionResult>): Promise<RiskActionResult> => {
    if (!current || inFlight.current || locked.current)
      return { error: 'Read the current account risk before another action.' };
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    let result: RiskActionResult;
    try {
      result = await action();
    } catch {
      result = {
        check: true,
        error:
          'The account risk action could not be confirmed. Read the current account risk before another action.',
      };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
    if (result.success || result.check) {
      locked.current = true;
      setBlocked(true);
      if (result.success && result.risk) setReceipt(result.risk);
    }
    return result;
  };
  const readCurrent = async () => {
    if (!current || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const priorConfirmed = receipt;
    try {
      const result = await reloadRisk(priorConfirmed ?? current);
      if (!result.risk) {
        setReview({
          error: result.error ?? 'The current account risk could not be confirmed. Read it again.',
        });
        return;
      }
      const fresh = result.risk;
      setCurrent(fresh);
      setReceipt(null);
      setOverrideResult(null);
      setRecomputeResult(null);
      setBlocked(false);
      locked.current = false;
      setReview({
        success: priorConfirmed
          ? 'Current account risk read.'
          : 'Current account risk read. The earlier action is not confirmed. Review the retained draft before deciding.',
      });
    } catch {
      setReview({ error: 'The current account risk could not be read. Try the read again.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const maxLocal = (() => {
    const date = new Date(Date.now() + TRUST_OVERRIDE_MAX_DAYS * 86_400_000);
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  })();

  if (!current)
    return (
      <p className="p-16 text-sm text-text-muted">
        The exact account risk could not be confirmed. Refresh the page before acting.
      </p>
    );
  const hasOverride = Boolean(current.override);
  return (
    <div className="space-y-24 p-16">
      <p className="text-xs text-text-muted">
        Current level: {current.effectiveLevel} · score {current.score}
        {current.override ? ' (pinned)' : ' (computed)'}
      </p>
      {receipt ? (
        <p className="text-xs text-text-muted">
          Confirmed receipt: {receipt.effectiveLevel} · score {receipt.score}
          {receipt.override ? ' (pinned)' : ' (computed)'}
        </p>
      ) : null}
      <Feedback result={review} />
      {blocked ? (
        <button type="button" className="nx-btn-secondary" disabled={busy} onClick={readCurrent}>
          Read current account risk
        </button>
      ) : null}
      <section aria-labelledby={`${id}-recompute`} className="space-y-8">
        <h3 id={`${id}-recompute`} className="text-sm font-semibold text-text">
          Recompute now
        </h3>
        <p className="text-xs text-text-muted">
          The worker recomputes on its own schedule. This does it immediately, from the signals as
          they stand — useful straight after dismissing one.
        </p>
        <Feedback result={recomputeResult} />
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={recomputing || busy || blocked}
          onClick={async () => {
            setRecomputing(true);
            setRecomputeResult(null);
            const outcome = await run(() => recomputeRisk(current));
            setRecomputeResult(outcome);
            setRecomputing(false);
          }}
        >
          {recomputing ? 'Recomputing…' : 'Recompute score'}
        </button>
      </section>

      <section aria-labelledby={`${id}-override`} className="space-y-12">
        <h3 id={`${id}-override`} className="text-sm font-semibold text-text">
          Pin the trust level
        </h3>
        <Feedback result={overrideResult} />
        <div className="grid gap-12 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-level`} className="nx-label">
              Level
            </label>
            <select
              id={`${id}-level`}
              className="nx-input"
              value={level}
              disabled={busy}
              onChange={(event) => setLevel(event.target.value as TrustLevel)}
            >
              {LEVELS.map((option) => (
                <option key={option.level} value={option.level}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-expires`} className="nx-label">
              Until (at most {TRUST_OVERRIDE_MAX_DAYS} days)
            </label>
            <input
              id={`${id}-expires`}
              type="datetime-local"
              className="nx-input"
              max={maxLocal}
              value={expires}
              disabled={busy}
              onChange={(event) => setExpires(event.target.value)}
              aria-invalid={Boolean(overrideResult?.fieldErrors?.expiresAt)}
              aria-describedby={
                overrideResult?.fieldErrors?.expiresAt ? `${id}-expires-error` : undefined
              }
            />
            {overrideResult?.fieldErrors?.expiresAt ? (
              <p id={`${id}-expires-error`} className="mt-4 text-xs text-danger">
                {overrideResult.fieldErrors.expiresAt}
              </p>
            ) : null}
          </div>
        </div>
        <div>
          <label htmlFor={`${id}-reason`} className="nx-label">
            Reason (at least {APPROVAL_REASON_MIN} characters)
          </label>
          <textarea
            id={`${id}-reason`}
            className="nx-input"
            rows={2}
            maxLength={REASON_MAX}
            value={reason}
            disabled={busy}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <ConfirmButton
          label="Pin level"
          tone="danger"
          title={`Pin this account at ${level}?`}
          confirmLabel="Pin"
          pendingLabel="Pinning…"
          disabled={busy || blocked || !expires || reason.trim().length < APPROVAL_REASON_MIN}
          onConfirm={async () => {
            setOverrideResult(null);
            const date = new Date(expires);
            const at = Number.isFinite(date.getTime()) ? date.toISOString() : '';
            const outcome = await run(() => overrideTrust(current, level, at, reason));
            setOverrideResult(outcome);
            if (outcome.success) {
              setReason('');
            }
          }}
        >
          <p>
            The computed level is ignored and <strong>{level}</strong> applies
            {expires ? ` until ${new Date(expires).toLocaleString()}` : ''}. Trust level gates what
            the account can do without friction — posting links, messaging strangers, rate limits.
          </p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            {reason.trim()}
          </p>
        </ConfirmButton>
      </section>

      {hasOverride ? (
        <section className="space-y-8">
          <h3 className="text-sm font-semibold text-text">Remove the override</h3>
          <NoteAction
            label="Remove override"
            title="Remove the trust-level override?"
            confirmLabel="Remove"
            tone="secondary"
            noteLabel="Why"
            minLength={JUSTIFICATION_MIN}
            maxLength={REASON_MAX}
            consequence={<p>The computed level applies again immediately.</p>}
            disabled={busy || blocked}
            run={(note) => run(() => clearTrustOverride(current, note))}
          />
        </section>
      ) : null}
    </div>
  );
}
