'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { humanise, shortId } from '@/lib/format';
import { CASE_NOTE_MAX, CASE_NOTE_MIN } from '@/lib/limits';
import type { ReasonOption, StaffCaseOpened } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { openCase } from './actions';

const SEVERITIES = [1, 2, 3, 4, 5] as const;

/**
 * Opening a staff-raised case on the target this page is about.
 *
 * `POST /moderation/cases` (`moderation:case:create`). Idempotent per target on the server: if a case is
 * already open there, the note is attached to it and that case is returned — so the outcome below says
 * which happened rather than "case opened" either way, which would send a reviewer looking for a new case
 * that does not exist.
 *
 * Severity is optional and can only raise the reason's policy severity; "policy default" sends none.
 */
export function OpenCaseForm({
  targetType,
  targetId,
  reasons,
}: {
  targetType: string;
  targetId: string;
  reasons: ReasonOption[];
}) {
  const [reason, setReason] = useState('');
  const [severity, setSeverity] = useState('');
  const [opened, setOpened] = useState<StaffCaseOpened | null>(null);
  const [checkCase, setCheckCase] = useState(false);
  const writing = useRef(false);
  const reviewPath = `/content?targetType=${encodeURIComponent(targetType)}&targetId=${encodeURIComponent(targetId)}`;

  return (
    <div className="space-y-12 p-16">
      {opened ? (
        <div className="rounded-md border border-border bg-surface-sunken p-12 text-sm">
          <p className="font-medium text-text">
            {opened.created ? 'New case created' : 'Existing open case returned'}
          </p>
          <p className="mt-4 text-text-muted">
            <Link
              href={`/cases/${opened.caseId}`}
              className="nx-focusable rounded-sm text-accent-text underline"
              title={opened.caseId}
            >
              Open case {shortId(opened.caseId)}
            </Link>
            {opened.summary
              ? ` · ${humanise(opened.summary.reason)} · severity ${opened.summary.severity} · ${opened.summary.queueName}`
              : opened.created
                ? ''
                : ' · the case is outside your queues or opt-outs, so its details are withheld.'}
          </p>
          {opened.contained ? (
            <p className="mt-4 text-xs text-text-muted">
              The content is limited pending review (a <code>PENDING_REVIEW</code> label). That is
              containment, not a decision: no strike and nothing in the author&rsquo;s history.
            </p>
          ) : null}
        </div>
      ) : null}
      {opened || checkCase ? (
        <a className="nx-btn-ghost" href={reviewPath} target="_blank" rel="noopener noreferrer">
          Review cases about this target
        </a>
      ) : null}
      <div className="flex flex-wrap gap-12">
        <div>
          <label htmlFor="open-case-reason" className="nx-label">
            Reason
          </label>
          <select
            id="open-case-reason"
            className="nx-input"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required
          >
            <option value="">Choose a reason</option>
            {reasons.map((option) => (
              <option key={option.reason} value={option.reason}>
                {humanise(option.reason)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="open-case-severity" className="nx-label">
            Severity
          </label>
          <select
            id="open-case-severity"
            className="nx-input"
            value={severity}
            onChange={(event) => setSeverity(event.target.value)}
          >
            <option value="">Policy default for the reason</option>
            {SEVERITIES.map((value) => (
              <option key={value} value={String(value)}>
                {value} (raises only)
              </option>
            ))}
          </select>
        </div>
      </div>
      <NoteAction
        label="Open case"
        title="Open a staff-raised case?"
        confirmLabel="Open case"
        tone="primary"
        noteLabel="Why this needs review"
        hint={`Stored on the case and as the audit row's reason. At most ${CASE_NOTE_MAX} characters.`}
        minLength={CASE_NOTE_MIN}
        maxLength={CASE_NOTE_MAX}
        disabled={reason === '' || checkCase}
        pendingLabel="Opening…"
        consequence={
          <p>
            A case for {humanise(reason)} is opened on {humanise(targetType)} {shortId(targetId)}{' '}
            and queued for review, or — if one is already open there — this note is added to it. An
            immediate-escalation reason also limits the content pending review.
          </p>
        }
        run={async (note) => {
          if (writing.current) return { error: 'A case submission is already being reviewed.' };
          writing.current = true;
          setOpened(null);
          try {
            const outcome = await openCase(
              targetType,
              targetId,
              reason,
              note,
              severity === '' ? null : Number(severity),
            );
            if (outcome.opened && outcome.success && !outcome.actionUnconfirmed) {
              setOpened(outcome.opened);
              writing.current = false;
              return outcome;
            }
            if (outcome.actionUnconfirmed || !outcome.error) {
              setCheckCase(true);
              return {
                actionUnconfirmed: true,
                error:
                  'We could not confirm this case or note was recorded. Review cases about this target and their notes before submitting again.',
              };
            }
            writing.current = false;
            return outcome;
          } catch {
            setCheckCase(true);
            return {
              actionUnconfirmed: true,
              error:
                'We could not confirm this case or note was recorded. Review cases about this target and their notes before submitting again.',
            };
          }
        }}
      />
    </div>
  );
}
