'use client';

import { useActionState } from 'react';
import { requestVerification, type VerificationState } from '../actions';

/**
 * Request verification for a page.
 *
 * The evidence is free text, one reference per line — links or media the requester already controls.
 * Capped at ten server-side; the studio does not pre-truncate so the user sees exactly what they
 * entered, and the server is the authority on the limit.
 */
export function VerificationForm({ pageId }: { pageId: string }) {
  const [state, action, pending] = useActionState<VerificationState, FormData>(
    requestVerification,
    {},
  );

  return (
    <form action={action} className="space-y-12" noValidate>
      <input type="hidden" name="pageId" value={pageId} />

      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state.submitted ? (
        <p role="status" className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
          Verification request submitted. We&rsquo;ll review it and update this page.
        </p>
      ) : null}

      <div>
        <label htmlFor="evidence" className="nx-label">
          Supporting evidence
        </label>
        <textarea
          id="evidence"
          name="evidence"
          rows={4}
          className="nx-input resize-y"
          placeholder={
            'One link or reference per line\nhttps://example.com/press-coverage\n@your_official_handle'
          }
        />
        <p className="mt-4 text-xs text-text-subtle">
          Up to 10 references that establish this page represents a real, notable entity.
        </p>
      </div>

      <button type="submit" className="nx-btn-secondary" disabled={pending}>
        {pending ? 'Submitting…' : 'Request verification'}
      </button>
    </form>
  );
}
