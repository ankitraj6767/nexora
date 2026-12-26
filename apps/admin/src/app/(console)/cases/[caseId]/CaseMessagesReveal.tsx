'use client';

import { useId, useRef, useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { humanise, timestamp } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { CaseMessage, CaseMessages } from '@/lib/types';
import { ConfirmButton, Feedback } from '../../Confirm';
import { useStepUp } from '../../StepUp';
import { readCaseMessages } from './actions';

/** A sender label as a reviewer should read it. Only the subject is named; see `CaseMessageService`. */
function senderLabel(message: CaseMessage, subjectHandle: string | undefined): string {
  if (message.bySubject) {
    return subjectHandle
      ? `@${subjectHandle} (the account this case is about)`
      : 'The account this case is about';
  }
  const number = message.sender.startsWith('OTHER_') ? message.sender.slice('OTHER_'.length) : '';
  return number ? `Other participant ${number}` : 'Other participant';
}

/**
 * The reported private message and the few around it — the narrowest read in the console.
 *
 * <h2>Every guard is the server's; this component only states them</h2>
 * `GET /moderation/cases/{id}/messages` needs `moderation:message:read:case` (never `SUPER_ADMIN`), a
 * justification, a fifteen-minute step-up, a case opened from a participant's report of a message, and
 * the case assigned to the caller with a live lock. The window is configuration on the server — nothing
 * sent from here can widen it — and never includes anything sent after the report. Each read is audited
 * with the conversation, the message id range, the count and the reason.
 *
 * <h2>Nobody but the subject is named</h2>
 * In a one-to-one conversation the other participant is the reporter, so the server returns a sender id
 * only on the subject's messages and a per-response label for everybody else. This renders those labels
 * as "Other participant 1", "Other participant 2", and never tries to resolve them.
 *
 * <h2>Where the messages go</h2>
 * Into this component's state only: not the URL, not the page cache (the API answers `no-store`), not a
 * log. Hiding them or navigating away drops them; reading again is another audited access.
 */
export function CaseMessagesReveal({
  caseId,
  subjectHandle,
  anchorMessageId,
  subjectId,
}: {
  caseId: string;
  subjectHandle: string | undefined;
  anchorMessageId?: string;
  subjectId?: string;
}) {
  const presets: [string, ...string[]] = [
    `Reviewing the reported message on case ${caseId}`,
    `Checking the exchange around the report on case ${caseId}`,
  ];
  const [choice, setChoice] = useState(presets[0]);
  const [custom, setCustom] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [read, setRead] = useState<CaseMessages | null>(null);
  const reading = useRef(false);
  const { guard, prompt } = useStepUp();
  const selectId = useId();
  const customId = useId();
  const justification = choice === '__other__' ? custom : choice;
  const length = justification.trim().length;

  if (read) {
    return (
      <div className="space-y-12 p-16 text-sm">
        <Feedback result={result} />
        <p className="rounded-md border border-border bg-surface-sunken p-12 text-xs text-text-muted">
          You are seeing the reported message and up to {read.before} message(s) before and{' '}
          {read.after} after it, sent between {timestamp(read.windowFrom)} and{' '}
          {timestamp(read.windowTo)}, because a participant reported it (latest report{' '}
          {timestamp(read.reportedAt)}). Nothing sent after the report is included. This access is
          logged with your name and your stated reason.
          {read.group
            ? ' This is a group conversation: other participants may be bystanders who reported nothing.'
            : ''}
        </p>
        <ol className="space-y-8" aria-label="Messages around the reported message, oldest first">
          {read.messages.map((message) => (
            <li
              key={message.messageId}
              className={`rounded-md border p-12 ${message.reported ? 'border-danger' : 'border-border'}`}
            >
              <div className="flex flex-wrap items-center gap-8 text-xs text-text-muted">
                <span className="font-medium text-text">{senderLabel(message, subjectHandle)}</span>
                {message.reported ? <span className="nx-pill-danger">reported message</span> : null}
                {message.kind !== 'TEXT' ? (
                  <span className="nx-pill-neutral">{humanise(message.kind)}</span>
                ) : null}
                <time className="ml-auto" dateTime={message.sentAt}>
                  {timestamp(message.sentAt)}
                </time>
              </div>
              {message.unsent ? (
                <p className="mt-4 text-text-subtle">
                  Unsent by its sender. The text is not shown.
                </p>
              ) : message.body ? (
                <p className="mt-4 whitespace-pre-wrap break-words text-text">{message.body}</p>
              ) : (
                <p className="mt-4 text-text-subtle">
                  No text. Attachments are not shown in the console.
                </p>
              )}
              {message.editedAt ? (
                <p className="mt-4 text-xs text-text-subtle">
                  Edited {timestamp(message.editedAt)}; this is the current text.
                </p>
              ) : null}
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="nx-btn-ghost"
          onClick={() => {
            setRead(null);
            setResult(null);
          }}
        >
          Hide messages
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-12 p-16">
      <Feedback result={result} />
      <p className="text-xs text-text-muted">
        Private messages. Needs <code>moderation:message:read:case</code>, a reason, a recent
        second-factor check, and this case claimed by you. You will see the reported message and a
        small, fixed number around it — never anything sent after the report.
      </p>
      <div>
        <label htmlFor={selectId} className="nx-label">
          Reason for reading them
        </label>
        <select
          id={selectId}
          className="nx-input"
          value={choice}
          onChange={(event) => setChoice(event.target.value)}
        >
          {presets.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
          <option value="__other__">Something else (write it below)</option>
        </select>
      </div>
      {choice === '__other__' ? (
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
            aria-invalid={length > 0 && length < JUSTIFICATION_MIN}
          />
        </div>
      ) : null}
      {prompt}
      <ConfirmButton
        label="Read reported messages"
        tone="secondary"
        title="Read these private messages?"
        confirmLabel="Read and record"
        pendingLabel="Reading…"
        disabled={length < JUSTIFICATION_MIN}
        onConfirm={async () => {
          if (reading.current) return;
          reading.current = true;
          setResult(null);
          try {
            const outcome = await guard(() =>
              readCaseMessages(caseId, justification, { anchorMessageId, subjectId }),
            );
            if (outcome.actionUnconfirmed) {
              setResult({
                error:
                  'We could not confirm the reported message read. Nothing has been displayed; the read may have been audited.',
              });
              return;
            }
            setResult(outcome);
            if ('messages' in outcome && outcome.messages && outcome.success) {
              setRead(outcome.messages as CaseMessages);
            }
          } catch {
            setResult({
              error:
                'We could not confirm the reported message read. Nothing has been displayed; the read may have been audited.',
            });
          } finally {
            reading.current = false;
          }
        }}
      >
        <p>
          An audit row is written naming you, this case, the conversation, the messages shown and
          this reason. It cannot be undone.
        </p>
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {justification.trim()}
        </p>
      </ConfirmButton>
    </div>
  );
}
