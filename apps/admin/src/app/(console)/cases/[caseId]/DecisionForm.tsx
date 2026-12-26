'use client';

import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { DECISION_ACTIONS, DURATION_REQUIRED, type DecisionAction } from '@/lib/types';
import { exactCount, humanise } from '@/lib/format';
import { decide, type DecisionState } from './actions';
import {
  DURATION_MAX_SECONDS,
  POLICY_RULE_MAX,
  RATIONALE_MAX,
  readDecisionInput,
  decisionActionsForTarget,
  decisionActionLabel,
  type DecisionCommand,
} from './decision-input';

/**
 * The decision form.
 *
 * <h2>Actions are ordered least to most severe, and nothing is preselected</h2>
 * A default action is a recommendation, and on this form the recommendation would be applied by anybody
 * who submitted without reading. Ordering by severity means the most consequential options are the
 * furthest from where the cursor lands, which is the direction the friction should point.
 *
 * <h2>The duration field appears only when the action needs one</h2>
 * Rendering it always would leave a value sitting in the form for an action that ignores it, and a
 * reviewer who set 24 hours, changed the action to a removal, and submitted would reasonably believe the
 * duration applied to something.
 *
 * <h2>The rationale is labelled as internal, in the UI, not just in a comment</h2>
 * It is staff prose about a person and the subject never sees it — the appeal outcome note is what they
 * read. A reviewer who assumes otherwise writes the wrong thing in the wrong box, and the person
 * appealing gets an answer that does not address them.
 */
export function DecisionForm({
  caseId,
  lockToken,
  lockExpiresAt,
  subjectHandle,
  targetLabel,
  targetType,
  assignedToYou,
}: {
  caseId: string;
  lockToken: string | undefined;
  lockExpiresAt?: string;
  subjectHandle?: string;
  targetLabel: string;
  targetType: string;
  assignedToYou: boolean;
}) {
  const [state, setState] = useState<DecisionState>({});
  const [pending, setPending] = useState(false);
  const writing = useRef(false);
  const [action, setAction] = useState<DecisionAction | ''>('');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<{ data: FormData; command: DecisionCommand } | null>(
    null,
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmTitle = useId();
  const confirmDescription = useId();
  const availableActions = decisionActionsForTarget(targetType);
  const actionLabel = (value: string) => decisionActionLabel(value, targetType) ?? humanise(value);

  if (state.outcome) {
    const outcome = state.outcome;
    return (
      <div className="px-16 py-24">
        <p role="status" className="font-medium text-success">
          Decision recorded: {actionLabel(outcome.action)}
        </p>
        <dl className="mt-12 space-y-4 text-sm text-text-muted">
          <div>
            <dt className="inline font-medium text-text">Decision reference: </dt>
            <dd className="inline break-all nx-num">{outcome.decisionId}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-text">Rule cited: </dt>
            <dd className="inline">{outcome.policyRule}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-text">Strike issued: </dt>
            <dd className="inline">{outcome.strikeIssued ? 'yes' : 'no'}</dd>
          </div>
          {outcome.labelsApplied.length > 0 ? (
            <div>
              <dt className="inline font-medium text-text">Labels: </dt>
              <dd className="inline">{outcome.labelsApplied.join(', ')}</dd>
            </div>
          ) : null}
          {outcome.restrictionsApplied.length > 0 ? (
            <div>
              <dt className="inline font-medium text-text">Restrictions: </dt>
              <dd className="inline">{outcome.restrictionsApplied.join(', ')}</dd>
            </div>
          ) : null}
        </dl>

        {/*
          The two-person control, surfaced. The server tells us when a decision awaits a second approver;
          some enforcement is deferred until then. Do not imply it is final.
        */}
        {outcome.awaitingConfirmation ? (
          <p className="mt-16 rounded-md bg-warning-subtle px-12 py-8 text-sm text-warning">
            This decision needs a second approver before it is final. Another senior reviewer has to
            confirm it.
          </p>
        ) : null}

        <div className="mt-24 flex flex-wrap gap-8">
          <Link href="/queues" className="nx-btn-primary">
            Next case
          </Link>
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            Refresh case history
          </button>
        </div>
      </div>
    );
  }

  if (!lockToken || !assignedToYou) {
    return (
      <div className="px-16 py-24 text-sm text-text-muted">
        <p className="font-medium text-text">This page has no usable claim receipt.</p>
        <p className="mt-4">
          A decision needs an assigned case and the claim receipt issued when it was claimed. Claim
          it from the queue to decide.
        </p>
        <Link href="/queues" className="nx-btn-secondary mt-16">
          Back to queues
        </Link>
      </div>
    );
  }

  const needsDuration = action !== '' && DURATION_REQUIRED.includes(action);
  const unavailable = pending || state.lockLost === true || state.unconfirmed === true;

  return (
    <form
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (unavailable || writing.current) {
          return;
        }
        const data = new FormData(event.currentTarget);
        const input = readDecisionInput(data);
        if (!input.ok) {
          setReviewError(input.error);
          return;
        }
        if (!availableActions.includes(input.command.action)) {
          setReviewError(
            'That action is not supported for this case target. No decision was sent.',
          );
          return;
        }
        setReviewError(null);
        setCandidate({ data, command: input.command });
        dialog.current?.showModal();
      }}
      className="space-y-16 p-16"
      noValidate
    >
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="lockToken" value={lockToken} />

      {reviewError || state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {reviewError ?? state.error}
          {state.lockLost ? (
            <>
              {' '}
              <Link href="/queues" className="underline">
                Return to the queue
              </Link>
              .
            </>
          ) : null}
          {state.unconfirmed ? (
            <>
              {' '}
              <button type="button" className="underline" onClick={() => window.location.reload()}>
                Reload case
              </button>
              .
            </>
          ) : null}
        </p>
      ) : null}

      {lockExpiresAt ? (
        <p className="text-xs text-text-subtle">
          Your claim on this case expires at{' '}
          <time dateTime={lockExpiresAt}>{new Date(lockExpiresAt).toLocaleTimeString()}</time>.
          After that the decision is refused and the case returns to the queue.
        </p>
      ) : null}

      <div>
        <label htmlFor="action" className="nx-label">
          Action
        </label>
        <select
          id="action"
          name="action"
          className="nx-input"
          value={action}
          disabled={pending}
          onChange={(event) => setAction(event.target.value as DecisionAction | '')}
          required
        >
          {/* An empty first option rather than a preselected action. See the component comment. */}
          <option value="">Choose an action…</option>
          {availableActions.map((candidate) => (
            <option key={candidate} value={candidate}>
              {actionLabel(candidate)}
            </option>
          ))}
        </select>
        <p className="mt-4 text-xs text-text-subtle">
          Ordered least to most severe. Suspension and ban need senior permissions; the server
          refuses them otherwise.
        </p>
        {availableActions.length < DECISION_ACTIONS.length ? (
          <p className="mt-4 text-xs text-warning">
            Sensitive and age-restricted labels and content removal are not supported for this
            target.
            {targetType === 'COMMUNITY'
              ? ' Reach limit affects recommendations only; it does not quarantine the community or change access.'
              : ' Page reach limits are also unavailable.'}
          </p>
        ) : null}
      </div>

      <div>
        <label htmlFor="policyRule" className="nx-label">
          Policy rule broken
        </label>
        <input
          id="policyRule"
          name="policyRule"
          className="nx-input"
          placeholder="spam.unsolicited-bulk-content"
          maxLength={POLICY_RULE_MAX}
          disabled={pending}
          required
        />
        <p className="mt-4 text-xs text-text-subtle">
          The specific rule, not a category. This is what the account is told, and what their appeal
          is answered against.
        </p>
      </div>

      {needsDuration ? (
        <div>
          <label htmlFor="durationSeconds" className="nx-label">
            Duration (seconds)
          </label>
          <input
            id="durationSeconds"
            name="durationSeconds"
            type="number"
            min={1}
            max={DURATION_MAX_SECONDS}
            disabled={pending}
            className="nx-input"
            // 7 days. A default here is safe in a way that a default action is not: the field only
            // exists once a time-boxed action is chosen, so the reviewer has already decided the
            // shape of the outcome and is only choosing its length.
            defaultValue={604800}
            required
          />
          <p className="mt-4 text-xs text-text-subtle">
            604800 is 7 days. The maximum is 365 days. A temporary action needs an explicit end.
          </p>
        </div>
      ) : null}

      <div>
        <label htmlFor="rationale" className="nx-label">
          Internal rationale <span className="font-normal text-text-muted">(optional)</span>
        </label>
        <textarea
          id="rationale"
          name="rationale"
          className="nx-input"
          rows={3}
          maxLength={RATIONALE_MAX}
          disabled={pending}
        />
        <p className="mt-4 text-xs text-text-subtle">
          Never shown to the account. It is for the next reviewer and for an audit. What the person
          reads is the appeal outcome note.
        </p>
      </div>

      <button
        type="submit"
        className="nx-btn-primary"
        disabled={unavailable || action === '' || !availableActions.includes(action)}
      >
        {pending ? 'Recording…' : 'Review decision'}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={confirmTitle}
        aria-describedby={confirmDescription}
        className="nx-card w-full max-w-prose p-0 text-text backdrop:bg-[rgb(0_0_0/0.45)]"
        onClose={() => setCandidate(null)}
      >
        <div className="p-16">
          <h2 id={confirmTitle} className="text-base font-semibold">
            Confirm moderation decision
          </h2>
          <p id={confirmDescription} className="mt-8 text-sm text-text-muted">
            Check the specific case, action and policy rule before recording. The decision will be
            audited; some enforcement requires a second approver.
          </p>
          {candidate ? (
            <dl className="mt-16 space-y-8 text-sm">
              <div>
                <dt className="font-medium text-text">Case</dt>
                <dd className="nx-num break-all text-text-muted">{caseId}</dd>
              </div>
              <div>
                <dt className="font-medium text-text">Target</dt>
                <dd className="break-words text-text-muted">{targetLabel}</dd>
                {subjectHandle ? <dd className="text-text-muted">@{subjectHandle}</dd> : null}
              </div>
              <div>
                <dt className="font-medium text-text">Action</dt>
                <dd className="text-text-muted">{actionLabel(candidate.command.action)}</dd>
              </div>
              <div>
                <dt className="font-medium text-text">Policy rule</dt>
                <dd className="break-words text-text-muted">{candidate.command.policyRule}</dd>
              </div>
              {candidate.command.durationSeconds !== undefined ? (
                <div>
                  <dt className="font-medium text-text">Duration</dt>
                  <dd className="text-text-muted">
                    {exactCount(candidate.command.durationSeconds)} seconds
                  </dd>
                </div>
              ) : null}
              {candidate.command.rationale ? (
                <div>
                  <dt className="font-medium text-text">Internal rationale</dt>
                  <dd className="whitespace-pre-wrap break-words text-text-muted">
                    {candidate.command.rationale}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          <div className="mt-16 flex flex-wrap justify-end gap-8">
            <button type="button" className="nx-btn-ghost" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button
              type="button"
              className={
                candidate?.command.action === 'NO_ACTION' ? 'nx-btn-primary' : 'nx-btn-danger'
              }
              disabled={
                !candidate || unavailable || !availableActions.includes(candidate.command.action)
              }
              onClick={() => {
                if (
                  !candidate ||
                  unavailable ||
                  writing.current ||
                  !availableActions.includes(candidate.command.action)
                ) {
                  return;
                }
                writing.current = true;
                setPending(true);
                const data = candidate.data;
                dialog.current?.close();
                setCandidate(null);
                void decide({}, data)
                  .then((outcome) => {
                    if (!outcome.outcome && !outcome.error)
                      throw new Error('Missing decision receipt');
                    setState(outcome);
                    if (!outcome.outcome && !outcome.lockLost && !outcome.unconfirmed)
                      writing.current = false;
                  })
                  .catch(() => {
                    setState({
                      unconfirmed: true,
                      error:
                        'We could not confirm the decision was recorded. Reload the case and check its prior decisions before trying again.',
                    });
                  })
                  .finally(() => setPending(false));
              }}
            >
              Record decision
            </button>
          </div>
        </div>
      </dialog>
    </form>
  );
}
