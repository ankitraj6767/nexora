'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { DECISION_ACTIONS, DURATION_REQUIRED, type DecisionAction } from '@/lib/types';
import { humanise } from '@/lib/format';
import { decide, type DecisionState } from './actions';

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
}: {
  caseId: string;
  lockToken: string | undefined;
  lockExpiresAt?: string;
}) {
  const [state, formAction, pending] = useActionState<DecisionState, FormData>(decide, {});
  const [action, setAction] = useState<DecisionAction | ''>('');

  if (!lockToken) {
    return (
      <div className="px-16 py-24 text-sm text-text-muted">
        <p className="font-medium text-text">You don&rsquo;t hold this case.</p>
        <p className="mt-4">
          A decision needs the claim receipt issued when the case was claimed. Claim it from the
          queue to decide.
        </p>
        <Link href="/queues" className="nx-btn-secondary mt-16">
          Back to queues
        </Link>
      </div>
    );
  }

  if (state.outcome) {
    const outcome = state.outcome;
    return (
      <div className="px-16 py-24">
        <p role="status" className="font-medium text-success">
          Decision recorded: {humanise(outcome.action)}
        </p>
        <dl className="mt-12 space-y-4 text-sm text-text-muted">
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
          The two-person control, surfaced. A severe decision applies immediately and waits for a second
          approver; if the console did not say so, the confirmation step would be invisible and the
          decision would sit unconfirmed indefinitely.
        */}
        {outcome.awaitingConfirmation ? (
          <p className="mt-16 rounded-md bg-warning-subtle px-12 py-8 text-sm text-warning">
            This decision needs a second approver before it is final. Another senior reviewer has to
            confirm it.
          </p>
        ) : null}

        <Link href="/queues" className="nx-btn-primary mt-24">
          Next case
        </Link>
      </div>
    );
  }

  const needsDuration = action !== '' && DURATION_REQUIRED.includes(action);

  return (
    <form action={formAction} className="space-y-16 p-16" noValidate>
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="lockToken" value={lockToken} />

      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
          {state.lockLost ? (
            <>
              {' '}
              <Link href="/queues" className="underline">
                Return to the queue
              </Link>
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
          onChange={(event) => setAction(event.target.value as DecisionAction | '')}
          required
        >
          {/* An empty first option rather than a preselected action. See the component comment. */}
          <option value="">Choose an action…</option>
          {DECISION_ACTIONS.map((candidate) => (
            <option key={candidate} value={candidate}>
              {humanise(candidate)}
            </option>
          ))}
        </select>
        <p className="mt-4 text-xs text-text-subtle">
          Ordered least to most severe. Suspension and ban need senior permissions; the server
          refuses them otherwise.
        </p>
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
            className="nx-input"
            // 7 days. A default here is safe in a way that a default action is not: the field only
            // exists once a time-boxed action is chosen, so the reviewer has already decided the
            // shape of the outcome and is only choosing its length.
            defaultValue={604800}
            required
          />
          <p className="mt-4 text-xs text-text-subtle">
            604800 is 7 days. A temporary action with no end is a permanent one nobody chose, so
            this is required.
          </p>
        </div>
      ) : null}

      <div>
        <label htmlFor="rationale" className="nx-label">
          Internal rationale <span className="font-normal text-text-muted">(optional)</span>
        </label>
        <textarea id="rationale" name="rationale" className="nx-input" rows={3} maxLength={2000} />
        <p className="mt-4 text-xs text-text-subtle">
          Never shown to the account. It is for the next reviewer and for an audit. What the person
          reads is the appeal outcome note.
        </p>
      </div>

      <button type="submit" className="nx-btn-primary" disabled={pending || action === ''}>
        {pending ? 'Recording…' : 'Record decision'}
      </button>
    </form>
  );
}
