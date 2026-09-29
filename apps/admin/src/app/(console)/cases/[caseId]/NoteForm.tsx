'use client';

import { useId, useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { REVIEW_NOTE_MAX, REVIEW_NOTE_MIN } from '@/lib/limits';
import { Feedback } from '../../Confirm';
import { addCaseNote } from './actions';

/**
 * Adds a reviewer note to the case.
 *
 * No confirmation dialogue: a note changes nobody's standing, and friction here would only mean fewer
 * notes. But it is permanent — the server keeps notes append-only — so the form says that before the
 * reviewer writes, not after.
 */
export function NoteForm({ caseId }: { caseId: string }) {
  const [body, setBody] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, setPending] = useState(false);
  const fieldId = useId();
  const hintId = useId();
  const length = body.trim().length;
  const valid = length >= REVIEW_NOTE_MIN && length <= REVIEW_NOTE_MAX;

  return (
    <form
      className="space-y-8 border-t border-border p-16"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || pending) {
          return;
        }
        setPending(true);
        setResult(null);
        void addCaseNote(caseId, body)
          .then((outcome) => {
            setResult(outcome);
            if (outcome.note) {
              setBody('');
            }
          })
          .finally(() => setPending(false));
      }}
    >
      <Feedback result={result} />
      <label htmlFor={fieldId} className="nx-label">
        Add a note
      </label>
      <textarea
        id={fieldId}
        className="nx-input"
        rows={3}
        maxLength={REVIEW_NOTE_MAX}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        aria-describedby={hintId}
        aria-invalid={length > 0 && !valid}
        placeholder="What you checked, what you found, what the next reviewer should know"
      />
      <p id={hintId} className="text-xs text-text-subtle">
        Visible to everybody who can read this case, never to the account or the reporters. Notes
        cannot be edited or deleted. {length}/{REVIEW_NOTE_MAX}
      </p>
      <button type="submit" className="nx-btn-secondary" disabled={!valid || pending}>
        {pending ? 'Adding…' : 'Add note'}
      </button>
    </form>
  );
}
