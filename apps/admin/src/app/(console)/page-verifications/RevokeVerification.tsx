'use client';

import { useState } from 'react';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { PageSummary } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { lookUpPage, revokeVerification } from './actions';

/**
 * Revoke a badge from an already-verified page, found by slug.
 *
 * A two-step control on purpose: look the page up, see its name and follower count, then revoke. Revoking
 * from a pasted id alone is how the wrong page loses its badge.
 */
export default function RevokeVerification() {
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
