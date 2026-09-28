'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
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
import { clearTrustOverride, overrideTrust, recomputeRisk } from '../../actions';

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
 * server refuses changing your own level. Pinning needs an expiry — at most 90 days — because an override
 * with no end is a permanent exception nobody reviews.
 */
export function RiskControls({ userId, hasOverride }: { userId: string; hasOverride: boolean }) {
  const id = useId();
  const router = useRouter();
  const [recomputeResult, setRecomputeResult] = useState<ActionResult | null>(null);
  const [level, setLevel] = useState<TrustLevel>('T1');
  const [expires, setExpires] = useState('');
  const [reason, setReason] = useState('');
  const [overrideResult, setOverrideResult] = useState<ActionResult | null>(null);
  const [recomputing, setRecomputing] = useState(false);

  const maxLocal = (() => {
    const date = new Date(Date.now() + TRUST_OVERRIDE_MAX_DAYS * 86_400_000);
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  })();

  return (
    <div className="space-y-24 p-16">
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
          disabled={recomputing}
          onClick={async () => {
            setRecomputing(true);
            setRecomputeResult(null);
            const outcome = await recomputeRisk(userId);
            setRecomputeResult(outcome);
            setRecomputing(false);
            if (outcome.success) {
              router.refresh();
            }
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
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <ConfirmButton
          label="Pin level"
          tone="danger"
          title={`Pin this account at ${level}?`}
          confirmLabel="Pin"
          pendingLabel="Pinning…"
          disabled={!expires || reason.trim().length < APPROVAL_REASON_MIN}
          onConfirm={async () => {
            setOverrideResult(null);
            const at = expires ? new Date(expires).toISOString() : '';
            const outcome = await overrideTrust(userId, level, at, reason);
            setOverrideResult(outcome);
            if (outcome.success) {
              setReason('');
              router.refresh();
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
            run={(note) => clearTrustOverride(userId, note)}
            onDone={() => router.refresh()}
          />
        </section>
      ) : null}
    </div>
  );
}
