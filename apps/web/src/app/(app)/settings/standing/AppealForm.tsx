'use client';

import { useState, useTransition } from 'react';
import { absoluteTime } from '@/lib/format';
import { fileAppeal } from './appeal-actions';

const REASONS = [
  { value: '', label: 'Choose a reason (optional)' },
  { value: 'MISTAKE', label: 'I didn’t break the rules' },
  { value: 'CONTEXT', label: 'The context was missed' },
  { value: 'TOO_SEVERE', label: 'The action was too severe' },
  { value: 'ACCOUNT_COMPROMISED', label: 'Someone else used my account' },
  { value: 'OTHER', label: 'Something else' },
] as const;

/**
 * Appeal one decision. Not optimistic: an appeal is a request to a person, and "sent" must mean the server has
 * it and a review deadline exists.
 */
export function AppealForm({ decisionId }: { decisionId: string }) {
  const [open, setOpen] = useState(false);
  const [statement, setStatement] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (sent) {
    return (
      <p role="status" className="mt-8 text-sm text-text">
        {sent}
      </p>
    );
  }

  if (!open) {
    return (
      <button type="button" className="nx-btn-secondary mt-8" onClick={() => setOpen(true)}>
        Appeal this decision
      </button>
    );
  }

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await fileAppeal(decisionId, statement, reason || undefined);
      if (!result.ok) {
        setError(result.error ?? 'We could not send your appeal.');
        return;
      }
      setSent(
        result.slaDeadline
          ? `Appeal sent. A different reviewer will look at it by ${absoluteTime(result.slaDeadline)}.`
          : 'Appeal sent. A different reviewer will look at it.',
      );
    });
  };

  return (
    <form onSubmit={submit} className="mt-8 space-y-8" noValidate>
      <div>
        <label htmlFor={`reason-${decisionId}`} className="nx-label">
          Reason
        </label>
        <select
          id={`reason-${decisionId}`}
          className="nx-input"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        >
          {REASONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`statement-${decisionId}`} className="nx-label">
          Anything you want the reviewer to know{' '}
          <span className="font-normal text-text-muted">(optional)</span>
        </label>
        <textarea
          id={`statement-${decisionId}`}
          className="nx-input"
          rows={4}
          maxLength={2000}
          value={statement}
          onChange={(event) => setStatement(event.target.value)}
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-8">
        <button
          type="button"
          className="nx-btn-ghost"
          disabled={pending}
          onClick={() => setOpen(false)}
        >
          Cancel
        </button>
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          <span aria-live="polite">{pending ? 'Sending…' : 'Send appeal'}</span>
        </button>
      </div>
    </form>
  );
}
