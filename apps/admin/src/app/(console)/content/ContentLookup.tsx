'use client';

import { useRef, useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ContentSnapshot } from '@/lib/types';
import { Feedback } from '../Confirm';
import { readContent } from './actions';
import { SnapshotView } from './SnapshotView';

/**
 * Reading a piece of content outside any case, as a deliberate act.
 *
 * <h2>Why this is a button and not the page load</h2>
 * `GET /moderation/content/{type}/{id}` needs `posts:post:read:case`, a justification header, and writes
 * an audit row naming the target, its owner and the fields shown. Loading it with the page would record a
 * read on every visit and make "who looked at this, and why" unanswerable. The same reasoning as the
 * contact reveal on the account screen, and the same mechanism: the reason is sent through the API
 * client's `justification` option, never assembled here.
 *
 * <h2>Where the content goes</h2>
 * Into this component's state only — not the URL, not the page cache. Navigating away drops it; reading it
 * again is another audited access. Rendering is `SnapshotView`, shared with the case page.
 */
export function ContentLookup({ targetType, targetId }: { targetType: string; targetId: string }) {
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [snapshot, setSnapshot] = useState<ContentSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const reading = useRef(false);
  const length = justification.trim().length;

  if (snapshot) {
    return (
      <div className="space-y-16 p-16 text-sm">
        <Feedback result={result} />
        <SnapshotView snapshot={snapshot} headingPrefix="lookup" />
        <button
          type="button"
          className="nx-btn-ghost"
          onClick={() => {
            setSnapshot(null);
            setResult(null);
          }}
        >
          Hide content
        </button>
      </div>
    );
  }

  return (
    <form
      className="space-y-12 p-16"
      onSubmit={(event) => {
        event.preventDefault();
        if (length < JUSTIFICATION_MIN || reading.current) {
          return;
        }
        reading.current = true;
        setPending(true);
        setResult(null);
        void readContent(targetType, targetId, justification)
          .then((outcome) => {
            setResult(outcome);
            if (outcome.snapshot) {
              setSnapshot(outcome.snapshot);
              setJustification('');
            }
          })
          .catch(() =>
            setResult({
              error:
                'We could not confirm the content read. Nothing has been displayed; the read may have been audited.',
            }),
          )
          .finally(() => {
            reading.current = false;
            setPending(false);
          });
      }}
    >
      <Feedback result={result} />
      <p className="text-xs text-text-muted">
        Needs <code>posts:post:read:case</code> (plus <code>media:asset:read:case</code>,{' '}
        <code>pages:page:read</code>, <code>communities:community:read</code> or{' '}
        <code>admin:user:read</code> for those types; media on any type renders only with{' '}
        <code>media:asset:read:case</code>). Every read is recorded with your reason. Messages
        cannot be read here.
      </p>
      <div>
        <label htmlFor="content-justification" className="nx-label">
          Why you need to see it (at least {JUSTIFICATION_MIN} characters)
        </label>
        <textarea
          id="content-justification"
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          value={justification}
          onChange={(event) => setJustification(event.target.value)}
          placeholder="Ticket or case reference and what you are checking"
          aria-describedby="content-justification-hint"
          aria-invalid={length > 0 && length < JUSTIFICATION_MIN}
        />
        <p id="content-justification-hint" className="mt-4 text-xs text-text-subtle">
          {length < JUSTIFICATION_MIN
            ? `${JUSTIFICATION_MIN - length} more character(s) needed.`
            : 'Sent as the request’s justification and stored on the audit row.'}
        </p>
      </div>
      <button
        type="submit"
        className="nx-btn-secondary"
        disabled={length < JUSTIFICATION_MIN || pending}
      >
        {pending ? 'Reading…' : 'Read content and record'}
      </button>
    </form>
  );
}
