'use client';

import { useState } from 'react';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { PageSummary } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { decideVerification, lookUpPage, revokeVerification } from './actions';

/**
 * Approve or reject one verification request.
 *
 * Nothing is preselected and both outcomes are confirmed. Approval is the consequential one — a badge is
 * what tells millions of readers "this is really them" — so it gets no less friction than rejection.
 */
export function DecideVerification({
  requestId,
  pageName,
}: {
  requestId: string;
  pageName: string;
}) {
  const [note, setNote] = useState('');
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [done, setDone] = useState(false);
  const justified = justification.trim().length >= JUSTIFICATION_MIN;

  if (done) {
    return <Feedback result={result} />;
  }

  const decide = async (approve: boolean) => {
    setResult(null);
    const outcome = await decideVerification(requestId, approve, note, justification);
    setResult(outcome);
    if (outcome.decided) {
      setDone(true);
    }
  };

  return (
    <div className="space-y-12">
      <Feedback result={result} />
      <div>
        <label htmlFor={`vnote-${requestId}`} className="nx-label">
          Note to the page <span className="font-normal text-text-muted">(required to reject)</span>
        </label>
        <textarea
          id={`vnote-${requestId}`}
          className="nx-input"
          rows={2}
          maxLength={1000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <p className="mt-4 text-xs text-text-subtle">
          The page&rsquo;s admins read this. Say what they would need to change.
        </p>
      </div>
      <div>
        <label htmlFor={`vjust-${requestId}`} className="nx-label">
          Audit justification (at least {JUSTIFICATION_MIN} characters)
        </label>
        <textarea
          id={`vjust-${requestId}`}
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          value={justification}
          onChange={(event) => setJustification(event.target.value)}
        />
        <p className="mt-4 text-xs text-text-subtle">Internal. Recorded on the audit row.</p>
      </div>
      <div className="flex flex-wrap gap-8">
        <ConfirmButton
          label="Approve"
          tone="primary"
          title={`Verify ${pageName}?`}
          confirmLabel="Approve and badge"
          pendingLabel="Approving…"
          disabled={!justified}
          onConfirm={() => decide(true)}
        >
          <p>
            {pageName} is shown as verified everywhere it appears. That tells readers the page is
            who it says it is.
          </p>
        </ConfirmButton>
        <ConfirmButton
          label="Reject"
          tone="danger"
          title={`Reject ${pageName}'s request?`}
          confirmLabel="Reject"
          pendingLabel="Rejecting…"
          disabled={!justified || note.trim().length === 0}
          onConfirm={() => decide(false)}
        >
          <p>The page&rsquo;s admins see this note and may resubmit:</p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            {note.trim()}
          </p>
        </ConfirmButton>
      </div>
    </div>
  );
}

/**
 * Revoke a badge from an already-verified page, found by slug.
 *
 * A two-step control on purpose: look the page up, see its name and follower count, then revoke. Revoking
 * from a pasted id alone is how the wrong page loses its badge.
 */
export function RevokeVerification() {
  const [slug, setSlug] = useState('');
  const [page, setPage] = useState<PageSummary | null>(null);
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [looking, setLooking] = useState(false);

  return (
    <div className="space-y-12 p-16">
      <Feedback result={result} />
      <form
        className="flex flex-wrap items-end gap-12"
        onSubmit={async (event) => {
          event.preventDefault();
          setLooking(true);
          setResult(null);
          setPage(null);
          const found = await lookUpPage(slug);
          setLooking(false);
          setResult(found.error ? found : null);
          if (found.page?.verified) {
            setPage(found.page);
          }
        }}
      >
        <div className="min-w-48 flex-1">
          <label htmlFor="revoke-slug" className="nx-label">
            Page slug
          </label>
          <input
            id="revoke-slug"
            className="nx-input"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            autoComplete="off"
          />
        </div>
        <button type="submit" className="nx-btn-secondary" disabled={looking || slug.trim() === ''}>
          {looking ? 'Looking up…' : 'Look up'}
        </button>
      </form>
      {page ? (
        <div className="space-y-12 rounded-md border border-border p-12">
          <p className="text-sm text-text">
            <span className="font-medium">{page.name}</span>{' '}
            <span className="text-text-muted">
              /{page.slug} · {page.category} · {page.followerCount} follower(s)
            </span>{' '}
            <span className="nx-pill-success">verified</span>
          </p>
          <div>
            <label htmlFor="revoke-justification" className="nx-label">
              Audit justification (at least {JUSTIFICATION_MIN} characters)
            </label>
            <textarea
              id="revoke-justification"
              className="nx-input"
              rows={2}
              maxLength={REASON_MAX}
              value={justification}
              onChange={(event) => setJustification(event.target.value)}
            />
          </div>
          <ConfirmButton
            label="Revoke badge"
            title={`Revoke ${page.name}'s verification?`}
            confirmLabel="Revoke"
            pendingLabel="Revoking…"
            disabled={justification.trim().length < JUSTIFICATION_MIN}
            onConfirm={async () => {
              setResult(null);
              const outcome = await revokeVerification(page.id, justification);
              setResult(outcome);
              if (outcome.success) {
                setPage(null);
                setJustification('');
                setSlug('');
              }
            }}
          >
            <p>
              {page.name} stops showing as verified immediately. Its admins can apply again through
              the normal request.
            </p>
            <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
              {justification.trim()}
            </p>
          </ConfirmButton>
        </div>
      ) : null}
    </div>
  );
}
