'use client';
import { useRef, useState } from 'react';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { PageSummary } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { lookUpPage, revokeVerification, type VerificationActionResult } from './actions';

/** Exact id and slug are confirmed before a staff member removes a badge. */
export default function RevokeVerification() {
  const [slug, setSlug] = useState('');
  const [page, setPage] = useState<PageSummary | null>(null);
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<VerificationActionResult | null>(null);
  const [looking, setLooking] = useState(false);
  const [pending, setPending] = useState(false);
  const gate = useRef(false);
  async function lookup() {
    if (gate.current || result?.check) return;
    gate.current = true;
    setLooking(true);
    setPage(null);
    setResult(null);
    try {
      const found = await lookUpPage(slug);
      setResult(found.error ? found : null);
      if (found.page?.verified) setPage(found.page);
    } catch {
      setResult({ error: 'The exact page could not be looked up.' });
    } finally {
      gate.current = false;
      setLooking(false);
    }
  }
  async function revoke() {
    if (gate.current || !page || result?.check) return;
    gate.current = true;
    setPending(true);
    setResult(null);
    let outcome: VerificationActionResult;
    try {
      outcome = await revokeVerification(page.id, page.slug, justification);
    } catch {
      outcome = {
        error:
          'Badge revocation could not be confirmed. Check the current page before trying again.',
        check: true,
      };
    }
    setResult(outcome);
    if (outcome.success) {
      setPage(null);
      setJustification('');
      setSlug('');
    }
    gate.current = false;
    setPending(false);
  }
  async function check() {
    if (gate.current || !page || !result?.check) return;
    gate.current = true;
    setLooking(true);
    try {
      const found = await lookUpPage(page.slug);
      if (found.page?.id === page.id) {
        if (found.page.verified) {
          setPage(found.page);
          setResult({
            error:
              'The page currently remains verified. You may explicitly confirm revocation again.',
          });
        } else {
          setPage(null);
          setResult({
            error:
              'The page currently has no verified badge. The original revocation could not be independently confirmed.',
          });
        }
      } else
        setResult({
          ...found,
          error:
            found.error ??
            'The exact page could not be confirmed. Check again before trying another revocation.',
          check: true,
        });
    } catch {
      setResult({
        error:
          'The exact page could not be confirmed. Check again before trying another revocation.',
        check: true,
      });
    } finally {
      gate.current = false;
      setLooking(false);
    }
  }
  return (
    <div className="space-y-12 p-16">
      <Feedback result={result} />
      <form
        className="flex flex-wrap items-end gap-12"
        onSubmit={(event) => {
          event.preventDefault();
          void lookup();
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
            disabled={looking || pending || Boolean(result?.check)}
            onChange={(event) => {
              setSlug(event.target.value);
              setPage(null);
              setResult(null);
              setJustification('');
            }}
            autoComplete="off"
          />
        </div>
        {!result?.check && (
          <button
            type="submit"
            className="nx-btn-secondary"
            disabled={looking || pending || slug.trim() === ''}
          >
            {looking ? 'Looking up…' : 'Look up'}
          </button>
        )}
      </form>
      {page && (
        <div className="space-y-12 rounded-md border border-border p-12">
          <p className="text-sm text-text">
            <span className="font-medium">{page.name}</span>{' '}
            <span className="text-text-muted">
              /{page.slug} · {page.category} · {page.followerCount} follower(s)
            </span>{' '}
            <span className="nx-pill-success">verified</span>
          </p>
          <label htmlFor="revoke-justification" className="nx-label">
            Audit justification (at least {JUSTIFICATION_MIN} characters)
          </label>
          <textarea
            id="revoke-justification"
            className="nx-input"
            rows={2}
            maxLength={REASON_MAX}
            value={justification}
            disabled={pending || Boolean(result?.check)}
            onChange={(event) => setJustification(event.target.value)}
          />
          {result?.check ? (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={looking || pending}
              onClick={check}
            >
              Check current badge
            </button>
          ) : (
            <ConfirmButton
              label="Revoke badge"
              title={`Revoke ${page.name}'s verification?`}
              confirmLabel="Revoke"
              pendingLabel="Revoking…"
              disabled={pending || justification.trim().length < JUSTIFICATION_MIN}
              onConfirm={revoke}
            >
              <p>
                {page.name} stops showing as verified immediately. Its admins can apply again
                through the normal request.
              </p>
              <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
                {justification.trim()}
              </p>
            </ConfirmButton>
          )}
        </div>
      )}
    </div>
  );
}
