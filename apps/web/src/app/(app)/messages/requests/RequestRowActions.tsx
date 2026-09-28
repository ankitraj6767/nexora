'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { acceptMessageRequest, declineMessageRequest } from '../messaging-actions';

/**
 * Accept / decline for one row of the requests queue.
 *
 * <h2>Why accepting navigates instead of confirming in place</h2>
 * An earlier version set a "Accepted" label on this row and left it there. That cannot work, and the
 * reason is worth writing down because it is not obvious: the server action calls
 * `revalidatePath('/messages/requests')`, and when a Server Action revalidates the route it was invoked
 * from, Next re-renders that route as part of the action's own response. The accepted request is no
 * longer in `GET /message-requests`, so this component unmounts and takes its confirmation with it. The
 * label flashed for a few milliseconds and vanished, which is indistinguishable from the click doing
 * nothing.
 *
 * Removing `router.refresh()` did not help, because `router.refresh()` was never what was re-rendering.
 *
 * So accepting now goes where the user was going anyway. Accepting a message request means "I want to
 * hear from this person", and the next thing anybody does is reply — so landing in the conversation is
 * both the honest outcome and one fewer click. The queue shrinking is then something the user observes
 * on their way back, not a state they are left staring at.
 *
 * <h2>Declining stays here, and the row does disappear</h2>
 * That is the right behaviour for a triage queue, and it is what every mail client does. It is safe only
 * because declining asks first: it is silent and permanent — the requester is never told, and the
 * uniqueness constraint on the request row means they cannot try again — so a mis-tap on a list of rows
 * must not be able to close that door. The confirmation step is the control that makes the disappearance
 * acceptable.
 */
export function RequestRowActions({
  requestId,
  conversationId,
}: {
  requestId: string;
  /** Where to go on accept. The conversation the request is attached to. */
  conversationId: string;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function accept() {
    setError(null);
    startTransition(async () => {
      const result = await acceptMessageRequest(requestId);
      if (result.ok) {
        router.push(`/messages/${conversationId}`);
      } else {
        setError(result.error ?? t('messages.acceptFailed'));
      }
    });
  }

  function decline() {
    setError(null);
    startTransition(async () => {
      const result = await declineMessageRequest(requestId);
      if (!result.ok) {
        setError(result.error ?? t('messages.declineFailed'));
      }
      // No success branch. The action revalidates this route, so the row leaves the list as part of the
      // action's response — there is nothing left to update and nothing to say.
    });
  }

  if (confirming) {
    return (
      <div className="flex flex-wrap items-center gap-8">
        <p className="text-xs text-text">{t('messages.declineConfirmShort')}</p>
        <button
          type="button"
          onClick={decline}
          disabled={isPending}
          className="nx-btn-danger px-12 text-xs"
        >
          {isPending ? t('messages.declining') : t('messages.declineYes')}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={isPending}
          className="nx-btn-ghost px-12 text-xs"
        >
          {t('common.cancel')}
        </button>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-8">
      <button
        type="button"
        onClick={accept}
        disabled={isPending}
        className="nx-btn-primary px-12 text-xs"
      >
        {isPending ? t('messages.accepting') : t('messages.acceptReply')}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={isPending}
        className="nx-btn-secondary px-12 text-xs"
      >
        {t('messages.decline')}
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
