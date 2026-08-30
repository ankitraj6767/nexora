'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { acceptMessageRequest, declineMessageRequest } from '../messaging-actions';

/**
 * Accept or decline a first-contact request, shown in place of the composer.
 *
 * <h2>Why the composer is replaced rather than disabled</h2>
 * Replying *is* accepting. A disabled input with a tooltip would be describing the same decision in a
 * weaker way, and it would leave the user hunting for the control. This says what the choice is and
 * offers exactly the two answers.
 *
 * The messages themselves stay readable above, deliberately: the decision is "do I want to keep hearing
 * from this person", and it cannot be made sensibly without seeing what they said.
 *
 * <h2>Why declining is worded as strongly as it is</h2>
 * Decline is silent and permanent. The requester is told nothing, no notification is raised, and the
 * uniqueness constraint on the request row means they cannot open the pair again — this is not a "not
 * now". Copy that implied otherwise would be a lie in the direction that harms the person making the
 * decision, because they would decline expecting a softer outcome than the one they get. Silence toward
 * the requester is the right design; hiding the finality from the decider is not.
 */
export function RequestDecision({
  requestId,
  senderName,
}: {
  requestId: string;
  senderName: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function run(action: () => Promise<{ ok: boolean; error?: string }>, thenGoToInbox: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error ?? 'That did not work.');
        return;
      }
      if (thenGoToInbox) {
        // A declined conversation is gone from every surface, so staying on it would render a page
        // describing something that no longer exists.
        router.push('/messages');
      } else {
        router.refresh();
      }
    });
  }

  return (
    <div className="nx-card space-y-12 p-16">
      <div>
        <h2 className="text-sm font-semibold text-text">Message request</h2>
        <p className="mt-4 text-xs text-text-muted">
          {senderName} isn’t someone you follow or are friends with. They can’t tell whether you
          have seen this, and they won’t be told if you decline.
        </p>
      </div>

      {confirmingDecline ? (
        <div className="space-y-8 rounded-md border border-danger p-12">
          <p className="text-xs text-text">
            Decline permanently? They won’t be notified, and they won’t be able to message you
            again.
          </p>
          <div className="flex items-center gap-8">
            <button
              type="button"
              onClick={() => run(() => declineMessageRequest(requestId), true)}
              disabled={isPending}
              className="nx-btn-danger px-12 text-xs"
            >
              {isPending ? 'Declining…' : 'Decline'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDecline(false)}
              disabled={isPending}
              className="nx-btn-ghost px-12 text-xs"
            >
              Go back
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-8">
          <button
            type="button"
            onClick={() => run(() => acceptMessageRequest(requestId), false)}
            disabled={isPending}
            className="nx-btn-primary"
          >
            {isPending ? 'Accepting…' : 'Accept and reply'}
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDecline(true)}
            disabled={isPending}
            className="nx-btn-secondary"
          >
            Decline
          </button>
          {/*
            Deliberately not a "Block" button. Blocking is the right tool for harassment and it exists on
            the profile, but putting it beside a first-contact decision frames every stranger as a threat
            and makes the harsher action the same single click as the ordinary one.
          */}
        </div>
      )}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
