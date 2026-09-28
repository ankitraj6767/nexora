'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { RuntimeSetting } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { useStepUp } from '../StepUp';
import { writeSetting } from './actions';

/**
 * Edits one runtime setting, or reverts it to its default.
 *
 * <h2>The bounds are shown, and not enforced here</h2>
 * `min` and `max` come from the catalogue and are printed next to the input. The console does not
 * pre-validate against them for `DURATION` settings (ISO-8601 parsing is the server's job, and a second
 * parser here could only disagree with it); for `INTEGER` settings the input's own `min`/`max` give the
 * browser's hint. Either way the authoritative answer is the server's `OUT_OF_BOUNDS`, rendered under the
 * input with `aria-describedby` so it is announced with the field.
 *
 * <h2>Before and after in the dialogue</h2>
 * The failure mode for a limit is a digit: 500 becoming 5000. The confirmation shows the effective value
 * now and the value it will become side by side.
 */
export function ConfigEditor({ setting }: { setting: RuntimeSetting }) {
  const id = useId();
  const router = useRouter();
  const { guard, prompt } = useStepUp();
  const [current, setCurrent] = useState(setting);
  const [value, setValue] = useState(setting.override ?? setting.effectiveValue);
  const [revert, setRevert] = useState(false);
  const [note, setNote] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);

  const isInteger = current.type === 'INTEGER';
  const noteReady = note.trim().length >= JUSTIFICATION_MIN;
  const next = revert ? current.defaultValue : value.trim();
  const changed = revert ? current.override !== undefined : value.trim() !== current.effectiveValue;
  const valueError = result?.fieldErrors?.value;
  const conflict = result?.code === 'CONFLICT';

  return (
    <div className="space-y-12">
      <Feedback result={result} />
      {conflict ? (
        <button type="button" className="nx-btn-secondary" onClick={() => router.refresh()}>
          Reload the current value
        </button>
      ) : null}

      <div className="flex flex-wrap items-end gap-16">
        <div>
          <label htmlFor={`${id}-value`} className="nx-label">
            New value {isInteger ? '(whole number)' : '(ISO-8601 duration, e.g. PT24H)'}
          </label>
          <input
            id={`${id}-value`}
            className="nx-input max-w-xs font-mono"
            inputMode={isInteger ? 'numeric' : 'text'}
            type={isInteger ? 'number' : 'text'}
            step={isInteger ? 1 : undefined}
            min={isInteger ? current.min : undefined}
            max={isInteger ? current.max : undefined}
            maxLength={64}
            value={revert ? current.defaultValue : value}
            disabled={revert}
            onChange={(event) => setValue(event.target.value)}
            aria-invalid={Boolean(valueError)}
            aria-describedby={`${id}-bounds${valueError ? ` ${id}-value-error` : ''}`}
          />
        </div>
        <label className="flex min-h-tap items-center gap-8 text-sm">
          <input
            type="checkbox"
            className="nx-focusable"
            checked={revert}
            disabled={current.override === undefined}
            onChange={(event) => setRevert(event.target.checked)}
          />
          Revert to the default ({current.defaultValue})
        </label>
      </div>
      <p id={`${id}-bounds`} className="text-xs text-text-subtle">
        Allowed: {current.min} to {current.max}, inclusive. Default {current.defaultValue}.
      </p>
      {valueError ? (
        <p id={`${id}-value-error`} role="alert" className="text-xs text-danger">
          {valueError}
        </p>
      ) : null}

      <div>
        <label htmlFor={`${id}-note`} className="nx-label">
          Why (at least {JUSTIFICATION_MIN} characters)
        </label>
        <textarea
          id={`${id}-note`}
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          aria-describedby={`${id}-note-hint`}
        />
        <p id={`${id}-note-hint`} className="mt-4 text-xs text-text-subtle">
          Kept in this setting&rsquo;s history and on the audit row, with your handle.
          {current.rateLimit ? ' Rate limits also need config:ratelimit:write.' : ''}
        </p>
      </div>

      <ConfirmButton
        label={revert ? 'Revert to default' : 'Apply value'}
        tone="primary"
        title={`Change ${current.key}?`}
        confirmLabel="Apply"
        pendingLabel="Applying…"
        disabled={!changed || !noteReady || (!revert && value.trim() === '')}
        onConfirm={async () => {
          setResult(null);
          // `guard` returns the plain ActionResult shape, so the written setting is captured from the
          // (possibly retried) call itself rather than read back off the result.
          let written: RuntimeSetting | undefined;
          const outcome = await guard(async () => {
            const attempt = await writeSetting(
              current.key,
              revert ? null : value,
              current.version,
              note,
            );
            written = attempt.setting;
            return attempt;
          });
          setResult(outcome);
          if (written) {
            setCurrent(written);
            setValue(written.override ?? written.effectiveValue);
            setRevert(false);
            setNote('');
            router.refresh();
          }
        }}
      >
        <p>
          <strong>{current.key}</strong> goes from <code>{current.effectiveValue}</code> to{' '}
          <code>{next || '—'}</code>
          {revert ? ' (the default)' : ''}. The server enforces it immediately and publishes it to
          clients through <code>/meta/config</code>.
        </p>
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {note.trim()}
        </p>
      </ConfirmButton>
      {prompt}
    </div>
  );
}
