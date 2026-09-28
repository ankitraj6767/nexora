'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { humanise, severityPill, shortId, timestamp } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ContentSnapshot } from '@/lib/types';
import { Feedback } from '../Confirm';
import { readContent } from './actions';

/** The body-like fields, shown first and with their line breaks kept. */
const PROSE_FIELDS = new Set(['body', 'textBody']);

/** One snapshot value as text. The snapshot is untrusted JSON, so every shape is handled explicitly. */
function display(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  if (typeof value === 'boolean') {
    return value ? 'yes' : 'no';
  }
  if (typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') {
    return key.endsWith('At') ? timestamp(value) : value;
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? 'none' : value.map((item) => display('', item)).join(', ');
  }
  return JSON.stringify(value);
}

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
 * again is another audited access.
 */
export function ContentLookup({ targetType, targetId }: { targetType: string; targetId: string }) {
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [snapshot, setSnapshot] = useState<ContentSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const length = justification.trim().length;

  if (snapshot) {
    const entries = Object.entries(snapshot.content ?? {}).sort(
      ([a], [b]) => Number(PROSE_FIELDS.has(b)) - Number(PROSE_FIELDS.has(a)),
    );
    return (
      <div className="space-y-16 p-16 text-sm">
        <Feedback result={result} />
        <dl className="flex flex-wrap gap-x-16 gap-y-4 text-xs text-text-muted">
          <div>
            <dt className="inline font-medium">Target: </dt>
            <dd className="inline" title={snapshot.targetId}>
              {humanise(snapshot.targetType)} {shortId(snapshot.targetId)}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium">Owner: </dt>
            <dd className="inline">
              {snapshot.ownerId ? (
                <Link
                  href={`/users/${snapshot.ownerId}`}
                  className="nx-focusable rounded-sm text-accent-text underline"
                  title={snapshot.ownerId}
                >
                  {shortId(snapshot.ownerId)}
                </Link>
              ) : (
                'none recorded'
              )}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium">Read: </dt>
            <dd className="inline">{timestamp(snapshot.readAt)}</dd>
          </div>
        </dl>

        <section aria-labelledby="snapshot-heading">
          <h3 id="snapshot-heading" className="mb-8 text-sm font-semibold text-text">
            Snapshot
          </h3>
          {entries.length === 0 ? (
            <p className="text-text-muted">The server returned no content fields.</p>
          ) : (
            <dl className="divide-y divide-border rounded-md border border-border">
              {entries.map(([key, value]) => (
                <div key={key} className="grid gap-4 px-12 py-8 sm:grid-cols-[12rem_1fr]">
                  <dt className="text-xs font-medium text-text-muted">{humanise(key)}</dt>
                  <dd
                    className={
                      PROSE_FIELDS.has(key)
                        ? 'whitespace-pre-wrap break-words text-text'
                        : 'break-all text-text'
                    }
                  >
                    {display(key, value)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>

        <section aria-labelledby="labels-heading">
          <h3 id="labels-heading" className="mb-8 text-sm font-semibold text-text">
            Active safety label
          </h3>
          {snapshot.labels.length === 0 ? (
            <p className="text-text-muted">None. The content is not labelled.</p>
          ) : (
            <ul className="space-y-4">
              {snapshot.labels.map((label) => (
                <li key={label.labelId} className="flex flex-wrap items-center gap-8">
                  <span className="nx-pill-warning">{humanise(label.labelType)}</span>
                  {label.reason ? <span>{label.reason}</span> : null}
                  <span className="text-xs text-text-subtle">
                    applied {timestamp(label.appliedAt)}
                  </span>
                  {label.caseId ? (
                    <Link
                      href={`/cases/${label.caseId}`}
                      className="nx-focusable rounded-sm text-xs text-accent-text underline"
                    >
                      case {shortId(label.caseId)}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="open-cases-heading">
          <h3 id="open-cases-heading" className="mb-8 text-sm font-semibold text-text">
            Open cases
          </h3>
          {snapshot.openCases.length === 0 ? (
            <p className="text-text-muted">
              None that your queues and opt-outs admit. Specialist queues your roles do not reach
              are excluded by the server.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="nx-table">
                <caption className="sr-only">Open cases about this target</caption>
                <thead>
                  <tr>
                    <th scope="col">Case</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Severity</th>
                    <th scope="col">Status</th>
                    <th scope="col">Opened</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.openCases.map((openCase) => (
                    <tr key={openCase.caseId}>
                      <td>
                        <Link
                          href={`/cases/${openCase.caseId}`}
                          className="nx-focusable rounded-sm text-accent-text underline"
                          title={openCase.caseId}
                        >
                          {shortId(openCase.caseId)}
                        </Link>
                      </td>
                      <td>{humanise(openCase.reason)}</td>
                      <td>
                        <span className={severityPill(openCase.severity)}>{openCase.severity}</span>
                      </td>
                      <td>{humanise(openCase.status)}</td>
                      <td className="text-xs">{timestamp(openCase.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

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
        if (length < JUSTIFICATION_MIN || pending) {
          return;
        }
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
          .finally(() => setPending(false));
      }}
    >
      <Feedback result={result} />
      <p className="text-xs text-text-muted">
        Needs <code>posts:post:read:case</code> (plus <code>pages:page:read</code>,{' '}
        <code>communities:community:read</code> or <code>admin:user:read</code> for those types).
        Every read is recorded with your reason. Messages cannot be read here.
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
