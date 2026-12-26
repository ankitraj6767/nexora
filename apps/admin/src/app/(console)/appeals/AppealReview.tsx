'use client';

import { useRef, useState } from 'react';
import { exactCount, humanise } from '@/lib/format';
import type { AppealOutcome, OriginalAppealDecision } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { assignAppeal, decideAppeal, type AppealActionResult } from './actions';
import { reversesOriginal } from './review-context';

/**
 * The two things a reviewer does with an appeal: take it, and answer it.
 *
 * <h2>Assign and decide are separate controls because they are separate permissions</h2>
 * `appeals:appeal:assign` is `SENIOR_MODERATOR` and above; `appeals:appeal:decide` is held from
 * `MODERATOR` up. The server does not require an appeal to be assigned before it is decided, so neither
 * control waits on the other — assignment is how a lead signals "I have this" to the rest of the queue.
 *
 * <h2>Outcomes are explained where they are chosen</h2>
 * The difference between overturned and modified is not obvious from the words, and it matters: a
 * modification reverses the original *and reopens the case* so a lesser decision can be recorded against
 * it. A reviewer who picks "modified" without knowing that leaves a case reopened with nobody working it.
 * Nothing is preselected, for the same reason the case decision form preselects nothing.
 */
const OUTCOMES: { value: AppealOutcome; label: string; note: string }[] = [
  {
    value: 'UPHELD',
    label: 'Uphold',
    note: 'The original decision stands. A note is optional but is the only explanation the person receives.',
  },
  {
    value: 'OVERTURNED',
    label: 'Overturn',
    note: 'The original was wrong. Its enforcement is reversed; unrelated restrictions may remain. A note is required.',
  },
  {
    value: 'MODIFIED',
    label: 'Modify',
    note: 'Reverse the original and reopen the case. An independent reviewer must record a lower action without increasing the strike weight or extending a timed restriction. A note is required.',
  },
  {
    value: 'INVALID',
    label: 'Invalid',
    note: 'Not an appeal that can be acted on — for example, the appellant is not the subject.',
  },
];

export function AppealReview({
  appealId,
  canAssign,
  original,
}: {
  appealId: string;
  canAssign: boolean;
  original: OriginalAppealDecision | null;
}) {
  const [outcome, setOutcome] = useState<AppealOutcome | ''>('');
  const [note, setNote] = useState('');
  const [result, setResult] = useState<AppealActionResult | null>(null);
  const [done, setDone] = useState(false);
  const [assigned, setAssigned] = useState(false);
  const [pending, setPending] = useState(false);
  const writing = useRef(false);
  const uncertain = () => ({
    error:
      'We could not confirm the appeal update. Reload the queue and check its status before trying again.',
    reloadRequired: true as const,
  });
  const chosen = OUTCOMES.find((option) => option.value === outcome);
  const needsNote = outcome !== '' && reversesOriginal(outcome);
  const groupName = `outcome-${appealId}`;

  if (done || result?.reloadRequired) {
    return (
      <div className="space-y-8">
        <Feedback result={result} />
        {result?.decided?.outcome === 'MODIFIED' ? (
          <a href="/queues" className="nx-btn-secondary">
            Continue to moderation queues
          </a>
        ) : null}
        {result?.reloadRequired && note ? (
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            Your note to the appellant: {note}
          </p>
        ) : null}
        {result?.reloadRequired ? (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            Reload appeal queue
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-12">
      <Feedback result={result} />
      {assigned ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending}
          onClick={() => window.location.reload()}
        >
          Refresh appeal queue
        </button>
      ) : null}
      {canAssign && !assigned ? (
        <ConfirmButton
          label="Assign to me"
          tone="secondary"
          title="Take this appeal into review?"
          confirmLabel="Assign to me"
          pendingLabel="Assigning…"
          disabled={pending}
          onConfirm={async () => {
            if (writing.current) return;
            writing.current = true;
            setPending(true);
            setResult(null);
            try {
              const receipt = await assignAppeal(appealId);
              if (!receipt.success && !receipt.error) throw new Error('Missing assignment receipt');
              setResult(receipt);
              if (receipt.success) setAssigned(true);
              if (!receipt.reloadRequired) writing.current = false;
            } catch {
              setResult(uncertain());
            } finally {
              setPending(false);
            }
          }}
        >
          <p>
            The appeal moves to in review under your name. You cannot take an appeal against a
            decision you made yourself; the server refuses it.
          </p>
        </ConfirmButton>
      ) : null}

      {original ? (
        <>
          <fieldset>
            <legend className="nx-label">Outcome</legend>
            <div className="space-y-8">
              {OUTCOMES.map((option) => (
                <label key={option.value} className="flex items-start gap-8 text-sm">
                  <input
                    type="radio"
                    name={groupName}
                    value={option.value}
                    className="nx-focusable mt-4"
                    checked={outcome === option.value}
                    disabled={pending}
                    onChange={() => setOutcome(option.value)}
                  />
                  <span>
                    <span className="font-medium text-text">{option.label}</span>
                    <span className="block text-xs text-text-muted">{option.note}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor={`note-${appealId}`} className="nx-label">
              Note to the appellant{' '}
              <span className="font-normal text-text-muted">
                {needsNote ? '(required)' : '(optional)'}
              </span>
            </label>
            <textarea
              id={`note-${appealId}`}
              className="nx-input"
              rows={3}
              maxLength={2000}
              value={note}
              disabled={pending}
              onChange={(event) => setNote(event.target.value)}
            />
            <p className="mt-4 text-xs text-text-subtle">
              The person who appealed reads this. Write it to them, not to a colleague.
            </p>
          </div>
          <ConfirmButton
            label={chosen ? `${chosen.label} appeal` : 'Choose an outcome'}
            tone={outcome === 'UPHELD' || outcome === 'INVALID' ? 'secondary' : 'primary'}
            title={chosen ? `${chosen.label} this appeal?` : 'Decide this appeal?'}
            confirmLabel={chosen ? chosen.label : 'Decide'}
            pendingLabel="Recording…"
            disabled={pending || outcome === '' || (needsNote && note.trim().length === 0)}
            onConfirm={async () => {
              if (outcome === '' || writing.current) {
                return;
              }
              writing.current = true;
              setPending(true);
              setResult(null);
              try {
                const decided = await decideAppeal(appealId, outcome, note);
                if (!decided.decided && !decided.error) throw new Error('Missing decision receipt');
                setResult(decided);
                if (decided.decided) setDone(true);
                else if (!decided.reloadRequired) writing.current = false;
              } catch {
                setResult(uncertain());
              } finally {
                setPending(false);
              }
            }}
          >
            {chosen ? <p>{chosen.note}</p> : null}
            <dl className="space-y-4 rounded-md bg-surface-sunken p-8 text-sm">
              <div>
                <dt className="font-medium">Original action</dt>
                <dd>{humanise(original.action)}</dd>
              </div>
              <div>
                <dt className="font-medium">Specific policy rule</dt>
                <dd className="break-words">{original.policyRule}</dd>
              </div>
              {original.durationSeconds != null ? (
                <div>
                  <dt className="font-medium">Original duration</dt>
                  <dd>{exactCount(original.durationSeconds)} seconds</dd>
                </div>
              ) : null}
            </dl>
            <p>
              An appeal is decided once. This is recorded against your account and cannot be edited.
            </p>
            {note.trim() ? (
              <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
                {note.trim()}
              </p>
            ) : null}
          </ConfirmButton>
        </>
      ) : null}
    </div>
  );
}
