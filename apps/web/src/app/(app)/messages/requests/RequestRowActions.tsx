'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { acceptMessageRequest, declineMessageRequest } from '../messaging-actions';
import { confirmedRequestDestination } from '../confirmed-request-destination';

/** Open only a confirmed conversation; a decline silently removes this row. */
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
  const [acceptedPath, setAcceptedPath] = useState<string | null>(null);
  const [acceptNeedsRefresh, setAcceptNeedsRefresh] = useState(false);
  const acceptStarted = useRef(false);
  const [isPending, startTransition] = useTransition();

  function accept() {
    if (acceptStarted.current) return;
    acceptStarted.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await acceptMessageRequest(requestId, conversationId);
        const destination = confirmedRequestDestination(result, conversationId);
        if (destination) {
          setAcceptedPath(destination);
          try {
            window.location.assign(destination);
          } catch {
            // The verified link remains available if this browser refuses document navigation.
          }
          return;
        }
        setError(result.error ?? t('messages.acceptUnconfirmed'));
        if (result.ok || result.code === 'ACCEPTANCE_UNCONFIRMED') {
          setAcceptNeedsRefresh(true);
        } else {
          acceptStarted.current = false;
        }
      } catch {
        setAcceptNeedsRefresh(true);
        setError(t('messages.acceptUnconfirmed'));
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

  if (acceptedPath) {
    return (
      <a href={acceptedPath} className="nx-btn-primary">
        {t('common.continue')}
      </a>
    );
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
        disabled={isPending || acceptNeedsRefresh}
        className="nx-btn-primary px-12 text-xs"
      >
        {isPending ? t('messages.accepting') : t('messages.acceptReply')}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={isPending || acceptNeedsRefresh}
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
