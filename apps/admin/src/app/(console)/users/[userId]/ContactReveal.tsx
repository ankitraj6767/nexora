'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { ContactDetails } from '@/lib/types';
import { ConfirmButton, Feedback } from '../../Confirm';
import { revealContact } from './actions';

/**
 * Reading an account's email, as a deliberate act.
 *
 * <h2>Never fetched on page load</h2>
 * `GET /admin/users/{id}/contact` requires `admin:user:contact:read:case`, a justification, and writes an
 * audit row naming the field. Loading it with the page would record a contact access on every view and
 * make the one audit query that matters — "who looked up this person's address, and why" — useless.
 * So it is a button, behind a written reason and a confirmation.
 *
 * <h2>Where the address goes</h2>
 * Into this component's state and nowhere else: not the URL, not the page cache, not a log. Navigating
 * away drops it, and reading it again is another audited access — which is the correct cost.
 */
export function ContactReveal({ userId, handle }: { userId: string; handle: string }) {
  return <ScopedContactReveal key={userId} userId={userId} handle={handle} />;
}
function ScopedContactReveal({ userId, handle }: { userId: string; handle: string }) {
  const gate = useRef(false);
  const [readPending, setReadPending] = useState(false);
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [contact, setContact] = useState<ContactDetails | null>(null);

  if (contact) {
    return (
      <div className="space-y-8 p-16 text-sm">
        <Feedback result={result} />
        <dl>
          <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">
            Primary email
          </dt>
          <dd className="mt-2 break-all text-text">
            {contact.email ?? 'None on record — this can happen for a deleted account.'}
          </dd>
        </dl>
        <button
          type="button"
          className="nx-btn-ghost"
          onClick={() => {
            setContact(null);
            setResult(null);
          }}
        >
          Hide
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-12 p-16">
      <Feedback result={result} />
      <p className="text-xs text-text-muted">
        Needs <code>admin:user:contact:read:case</code>. Every read is recorded with your reason,
        and the reason is what an investigation reads when it asks why somebody looked this address
        up.
      </p>
      <div>
        <label htmlFor="contact-justification" className="nx-label">
          Why you need it (at least {JUSTIFICATION_MIN} characters)
        </label>
        <textarea
          id="contact-justification"
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          disabled={readPending || Boolean(result?.actionUnconfirmed)}
          value={justification}
          onChange={(event) => setJustification(event.target.value)}
          placeholder="Case reference and what the address is needed for"
        />
      </div>
      <ConfirmButton
        label="Reveal contact details"
        tone="secondary"
        title={`Read @${handle}'s contact details?`}
        confirmLabel="Read and record"
        pendingLabel="Reading…"
        disabled={
          readPending ||
          Boolean(result?.actionUnconfirmed) ||
          justification.trim().length < JUSTIFICATION_MIN
        }
        onConfirm={async () => {
          if (gate.current || result?.actionUnconfirmed) return;
          gate.current = true;
          setReadPending(true);
          setResult(null);
          try {
            const outcome = await revealContact(userId, justification);
            if (outcome.contact && outcome.contact.userId !== userId.toLowerCase()) {
              setResult({
                error: 'Contact read could not be confirmed. Details are withheld.',
                actionUnconfirmed: true,
              });
              return;
            }
            setResult(outcome);
            if (outcome.contact) {
              setContact(outcome.contact);
              setJustification('');
            }
          } catch {
            setResult({
              error:
                'Contact read could not be confirmed. Details are withheld. Review the audit trail before a new read.',
              actionUnconfirmed: true,
            });
          } finally {
            gate.current = false;
            setReadPending(false);
          }
        }}
      >
        <p>
          An audit row is written naming you, @{handle}, the field read, and this reason. It cannot
          be undone.
        </p>
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {justification.trim()}
        </p>
      </ConfirmButton>
      {result?.actionUnconfirmed && (
        <p className="text-xs text-text-muted">
          Review the{' '}
          <Link href="/audit" className="underline">
            audit trail
          </Link>{' '}
          before opening a fresh account view. No contact read will run automatically.
        </p>
      )}
    </div>
  );
}
