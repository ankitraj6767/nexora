'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { FlagView } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { reloadFlag, setRollout } from './actions';

/**
 * Edits one flag's switch and percentage.
 *
 * <h2>The dialogue shows before and after</h2>
 * A rollout change is a number, and the failure mode is a typo: 5 becoming 50, or a flag switched on at
 * a percentage somebody set months ago and forgot. So the confirmation states the current value and the
 * new one side by side, which is the comparison an operator would otherwise have to do in their head.
 *
 * <h2>Kill switches get a different control</h2>
 * A kill switch is permanent and binary in practice — it exists to be pulled during an incident and
 * restored after — so it is offered as "turn off" / "turn back on" rather than as a percentage editor.
 * The same route serves both; the server requires `flags:killswitch:write` on top of `flags:write`.
 */
export function RolloutEditor({ flag }: { flag: FlagView }) {
  const [reviewed, setReviewed] = useState<{ source: FlagView; flag: FlagView } | null>(null);
  const current = reviewed?.source === flag ? reviewed.flag : flag;
  const router = useRouter();
  const locked = useRef(false),
    inFlight = useRef(false);
  const [blocked, setBlocked] = useState(false),
    [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ActionResult | null>(null);
  const [enabled, setEnabled] = useState(flag.enabled);
  const [percent, setPercent] = useState(String(flag.rolloutPercent));
  const [note, setNote] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const noteReady = note.trim().length >= JUSTIFICATION_MIN;
  const parsed = /^\d{1,3}$/.test(percent) ? Number(percent) : NaN;
  const percentValid = Number.isInteger(parsed) && parsed >= 0 && parsed <= 100;
  const changed = enabled !== current.enabled || parsed !== current.rolloutPercent;
  const id = current.key.replace(/[^a-z0-9]/gi, '-');

  const describe = (on: boolean, pct: number) => (on ? `on at ${pct}%` : 'off');

  const readCurrent = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    try {
      const response = await reloadFlag(current);
      if (!response.flag) {
        setReview({ error: response.error ?? 'Current flag could not be read.' });
        return;
      }
      setReviewed({ source: flag, flag: response.flag });
      setReview({
        success: `Current ${response.flag.key}: ${describe(response.flag.enabled, response.flag.rolloutPercent)}. Review your retained note and draft before deciding.`,
      });
      locked.current = false;
      setBlocked(false);
      router.refresh();
    } catch {
      setReview({ error: 'Current flag could not be read. Try the read again.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const apply = async (nextEnabled: boolean, nextPercent: number) => {
    if (inFlight.current || locked.current) return;
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    setResult(null);
    try {
      const outcome = await setRollout(current, nextEnabled, nextPercent, note);
      setResult(outcome);
      if (outcome.check) {
        locked.current = true;
        setBlocked(true);
      }
      if (outcome.flag && outcome.success) {
        setReviewed({ source: flag, flag: outcome.flag });
        setEnabled(outcome.flag.enabled);
        setPercent(String(outcome.flag.rolloutPercent));
        setNote('');
        router.refresh();
      }
    } catch {
      locked.current = true;
      setBlocked(true);
      setResult({
        error:
          'The flag change could not be confirmed. Read current configuration before another decision.',
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const readback = (
    <>
      {review ? <Feedback result={review} /> : null}
      {blocked ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={busy}
          onClick={() => void readCurrent()}
        >
          Read current flag
        </button>
      ) : null}
    </>
  );

  const noteField = (
    <div>
      <label htmlFor={`note-${id}`} className="nx-label">
        Audit note (at least {JUSTIFICATION_MIN} characters)
      </label>
      <textarea
        id={`note-${id}`}
        className="nx-input"
        rows={2}
        maxLength={REASON_MAX}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <p className="mt-4 text-xs text-text-subtle">
        Recorded on the audit row for this change, with your handle.
      </p>
    </div>
  );

  if (current.killSwitch) {
    const nextEnabled = !current.enabled;
    return (
      <div className="space-y-12">
        <Feedback result={result} />
        {readback}
        <p className="text-xs text-text-muted">
          Kill switch — currently <strong>{current.enabled ? 'on' : 'OFF'}</strong>. Needs{' '}
          <code>flags:killswitch:write</code>.
        </p>
        {noteField}
        <ConfirmButton
          label={nextEnabled ? 'Turn back on' : 'Turn off (pull switch)'}
          tone={nextEnabled ? 'primary' : 'danger'}
          title={nextEnabled ? `Restore ${current.key}?` : `Pull the ${current.key} kill switch?`}
          confirmLabel={nextEnabled ? 'Restore' : 'Pull switch'}
          pendingLabel="Publishing…"
          disabled={!noteReady || blocked || busy}
          onConfirm={() => apply(nextEnabled, current.rolloutPercent)}
        >
          <p>
            {nextEnabled
              ? `The feature comes back for everybody it applied to before (${current.rolloutPercent}%).`
              : 'The stored master switch is turned off; the server publishes the change before returning a successful receipt.'}
          </p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            {note.trim()}
          </p>
        </ConfirmButton>
      </div>
    );
  }

  return (
    <div className="space-y-12">
      <Feedback result={result} />
      {readback}
      <div className="flex flex-wrap items-end gap-16">
        <label className="flex min-h-tap items-center gap-8 text-sm">
          <input
            type="checkbox"
            className="nx-focusable"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Enabled
        </label>
        <div>
          <label htmlFor={`percent-${id}`} className="nx-label">
            Rollout %
          </label>
          <input
            id={`percent-${id}`}
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            step={1}
            className="nx-input w-96"
            value={percent}
            onChange={(event) => setPercent(event.target.value)}
            aria-invalid={!percentValid}
            aria-describedby={`percent-hint-${id}`}
          />
        </div>
        <p id={`percent-hint-${id}`} className="text-xs text-text-subtle">
          {enabled
            ? 'Share of signed-in accounts that get it when no targeting rule matches. Anonymous callers get it only at 100%.'
            : 'Kept while off, so re-enabling does not start from a stale value.'}
        </p>
      </div>
      {noteField}
      <ConfirmButton
        label="Apply rollout"
        tone="primary"
        title={`Change ${current.key}?`}
        confirmLabel="Apply"
        pendingLabel="Publishing…"
        disabled={blocked || busy || !changed || !percentValid || !noteReady}
        onConfirm={() => apply(enabled, parsed)}
      >
        <p>
          <strong>{current.key}</strong> goes from{' '}
          <strong>{describe(current.enabled, current.rolloutPercent)}</strong> to{' '}
          <strong>{percentValid ? describe(enabled, parsed) : '—'}</strong>, using the server’s
          existing publication path.
        </p>
        {current.ruleCount > 0 ? (
          <p>
            {current.ruleCount} targeting rule(s) are evaluated first, and the first match decides;
            the percentage only applies to accounts no rule matches.
          </p>
        ) : null}
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {note.trim()}
        </p>
      </ConfirmButton>
    </div>
  );
}
