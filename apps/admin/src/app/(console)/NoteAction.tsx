'use client';

import { useId, useState, type ReactNode } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { ConfirmButton, Feedback } from './Confirm';
import { useStepUp } from './StepUp';

/**
 * A written note, then a confirmation, then the action — the shape most operations writes share.
 *
 * Dead-letter replay and discard, approval decisions and signal triage all take a `note` the server
 * records on the row it changes. Each screen used to have to assemble the same three pieces (a labelled
 * textarea with a length hint, a `ConfirmButton` that restates the consequence and quotes the note, and
 * `Feedback`), so they are assembled once here.
 *
 * <h2>Step-up only when the route asks</h2>
 * `stepUp` wraps the call in `useStepUp().guard`, which shows the code prompt only after the server
 * answered `STEP_UP_REQUIRED`. Routes that do not declare `stepUpMinutes` should leave it off: the guard
 * is harmless there, but the prop documents which actions are expected to ask.
 */
export function NoteAction({
  label,
  title,
  confirmLabel,
  tone = 'danger',
  noteLabel = 'Note',
  hint,
  minLength,
  maxLength,
  disabled = false,
  stepUp = false,
  pendingLabel,
  consequence,
  run,
  onDone,
  onSettled,
}: {
  label: string;
  title: string;
  confirmLabel: string;
  tone?: 'danger' | 'primary' | 'secondary';
  noteLabel?: string;
  hint?: string;
  minLength: number;
  maxLength: number;
  disabled?: boolean;
  stepUp?: boolean;
  pendingLabel?: string;
  /** What will happen, restated in the dialogue above the quoted note. */
  consequence: ReactNode;
  run: (note: string) => Promise<ActionResult>;
  /** Called with the result once the action settled successfully. */
  onDone?: (result: ActionResult) => void;
  /** Optional observer for all outcomes, including transport uncertainty returned by step-up. */
  onSettled?: (result: ActionResult) => void;
}) {
  const id = useId();
  const [note, setNote] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const { guard, prompt } = useStepUp();
  const ready = note.trim().length >= minLength;

  return (
    <div className="space-y-8">
      <Feedback result={result} />
      <div>
        <label htmlFor={`${id}-note`} className="nx-label">
          {noteLabel} (at least {minLength} characters)
        </label>
        <textarea
          id={`${id}-note`}
          className="nx-input"
          rows={2}
          maxLength={maxLength}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
        />
        {hint ? (
          <p id={`${id}-hint`} className="mt-4 text-xs text-text-subtle">
            {hint}
          </p>
        ) : null}
      </div>
      <ConfirmButton
        label={label}
        title={title}
        confirmLabel={confirmLabel}
        tone={tone}
        pendingLabel={pendingLabel}
        disabled={disabled || !ready}
        onConfirm={async () => {
          setResult(null);
          const trimmed = note.trim();
          const outcome = stepUp ? await guard(() => run(trimmed)) : await run(trimmed);
          setResult(outcome);
          onSettled?.(outcome);
          if (outcome.success) {
            setNote('');
            onDone?.(outcome);
          }
        }}
      >
        {consequence}
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {note.trim()}
        </p>
      </ConfirmButton>
      {prompt}
    </div>
  );
}
