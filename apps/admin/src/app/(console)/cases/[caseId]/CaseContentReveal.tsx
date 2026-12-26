'use client';

import { useId, useRef, useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { humanise } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ContentSnapshot } from '@/lib/types';
import { Feedback } from '../../Confirm';
import { readContent } from '../../content/actions';
import { SnapshotView } from '../../content/SnapshotView';

/** Pre-written reasons that name the case, so the audit row always says which case the read was for. */
function presets(caseId: string): [string, ...string[]] {
  return [
    `Reviewing case ${caseId} before deciding it`,
    `Checking the context of case ${caseId} for an appeal`,
    `Quality review of the decision on case ${caseId}`,
  ];
}

const OTHER = '__other__';

/**
 * The reported content on a case, revealed on request with a stated reason.
 *
 * <h2>Why a reveal and not the page load</h2>
 * The content read (`GET /moderation/content/{type}/{id}`) needs `posts:post:read:case` and a
 * justification header, and writes an audit row naming the target, its owner, the fields shown and the
 * reason. Fetching it with the case would record a content read every time anybody opened the case, and
 * "who looked at this person's post, and why" would stop meaning anything. So the reviewer picks or writes
 * a reason — every preset names this case — and the read happens then.
 *
 * <h2>What is shown</h2>
 * `SnapshotView`, shared with the content lookup: the snapshot fields, the surrounding context (a
 * comment's post, the comment it replies to and its depth; a repost's original; a short video's companion
 * post), media blurred until asked for (and only with `media:asset:read:case`), the active label and the
 * other open cases on it. State only; navigating away drops it.
 */
export function CaseContentReveal({
  caseId,
  targetType,
  targetId,
}: {
  caseId: string;
  targetType: string;
  targetId: string;
}) {
  const options = presets(caseId);
  const [choice, setChoice] = useState<string>(options[0]);
  const [custom, setCustom] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [snapshot, setSnapshot] = useState<ContentSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const reading = useRef(false);
  const selectId = useId();
  const customId = useId();
  const hintId = useId();

  const justification = choice === OTHER ? custom : choice;
  const length = justification.trim().length;

  if (snapshot) {
    return (
      <div className="space-y-16 p-16 text-sm">
        <Feedback result={result} />
        <SnapshotView snapshot={snapshot} headingPrefix={`case-${caseId}`} />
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
        The {humanise(targetType).toLowerCase()} this case is about, as it is stored now — including
        content its audience rule hides from everybody else. Needs <code>posts:post:read:case</code>
        ; media renders only with <code>media:asset:read:case</code>. Each read is recorded with
        your reason.
      </p>
      <div>
        <label htmlFor={selectId} className="nx-label">
          Reason for reading it
        </label>
        <select
          id={selectId}
          className="nx-input"
          value={choice}
          onChange={(event) => setChoice(event.target.value)}
          aria-describedby={hintId}
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
          <option value={OTHER}>Something else (write it below)</option>
        </select>
      </div>
      {choice === OTHER ? (
        <div>
          <label htmlFor={customId} className="nx-label">
            Your reason (at least {JUSTIFICATION_MIN} characters)
          </label>
          <textarea
            id={customId}
            className="nx-input"
            rows={2}
            maxLength={REASON_MAX}
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            aria-describedby={hintId}
            aria-invalid={length > 0 && length < JUSTIFICATION_MIN}
          />
        </div>
      ) : null}
      <p id={hintId} className="text-xs text-text-subtle">
        {length < JUSTIFICATION_MIN
          ? `${JUSTIFICATION_MIN - length} more character(s) needed.`
          : 'Sent as the request’s justification and stored on the audit row.'}
      </p>
      <button
        type="submit"
        className="nx-btn-secondary"
        disabled={length < JUSTIFICATION_MIN || pending}
      >
        {pending ? 'Reading…' : 'Show reported content'}
      </button>
    </form>
  );
}
