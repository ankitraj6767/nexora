'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { CaseNotesRead } from '@/lib/case-notes';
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
export function NoteForm({
  caseId,
  pageRequest,
  onRead,
}: {
  caseId: string;
  pageRequest?: { cursor?: string };
  onRead: (page: CaseNotesRead) => void;
}) {
  const [body, setBody] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, setPending] = useState(false);
  const requestInFlight = useRef(false);
  const mounted = useRef(false);
  const [uncertain, setUncertain] = useState(false);
  const uncertainReceipt = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const fieldId = useId();
  const hintId = useId();
  const length = body.trim().length;
  const valid = length >= REVIEW_NOTE_MIN && length <= REVIEW_NOTE_MAX;

  return (
    <form
      className="space-y-8 border-t border-border p-16"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || requestInFlight.current || uncertainReceipt.current || uncertain) {
          return;
        }
        const location = window.location.href;
        const isCurrent = () => mounted.current && window.location.href === location;
        const markUnconfirmed = () => {
          if (!isCurrent()) return;
          uncertainReceipt.current = true;
          setUncertain(true);
          setResult({
            error:
              'The result could not be confirmed. Reload to check the notes before adding it again.',
          });
        };
        requestInFlight.current = true;
        setPending(true);
        setResult(null);
        void addCaseNote(caseId, body, pageRequest)
          .then((outcome) => {
            if (!isCurrent()) return;
            if (outcome.unconfirmed || (!outcome.recorded && !outcome.error)) {
              markUnconfirmed();
              return;
            }
            setResult({ success: outcome.success, error: outcome.error });
            if (outcome.recorded) {
              setBody('');
              if (outcome.notes) onRead(outcome.notes);
            }
          })
          .catch(markUnconfirmed)
          .finally(() => {
            requestInFlight.current = false;
            if (mounted.current) setPending(false);
          });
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
      <button type="submit" className="nx-btn-secondary" disabled={!valid || pending || uncertain}>
        {pending ? 'Adding…' : 'Add note'}
      </button>
    </form>
  );
}
