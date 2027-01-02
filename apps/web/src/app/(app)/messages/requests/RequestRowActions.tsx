'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { acceptMessageRequest, declineMessageRequest } from '../messaging-actions';
import { confirmedRequestDestination } from '../confirmed-request-destination';

/** Open only a confirmed conversation; a decline silently removes this row. */
export function RequestRowActions({
  requestId,
  conversationId,
  claimDecision,
}: {
  requestId: string;
  /** Where to go on accept. The conversation the request is attached to. */
  conversationId: string;
  /** A containing tray can fence individual dispatch against bulk selection. */
  claimDecision?: () => boolean;
}) {
  const t = useT();
  // Reconciliation must reread the authenticated tray in a fresh document.
  const requestsPath = '/messages/requests';
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedPath, setConfirmedPath] = useState<string | null>(null);
  const [decisionNeedsRefresh, setDecisionNeedsRefresh] = useState(false);
  const decisionStarted = useRef(false);
  const [isPending, startTransition] = useTransition();

  function accept() {
    if (decisionStarted.current || (claimDecision && !claimDecision())) return;
    decisionStarted.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await acceptMessageRequest(requestId, conversationId);
        const destination = confirmedRequestDestination(result, conversationId);
        if (destination) {
          setConfirmedPath(destination);
          try {
            window.location.assign(destination);
          } catch {
            // The verified link remains available if this browser refuses document navigation.
          }
          return;
        }
        setError(result.error ?? t('messages.acceptUnconfirmed'));
        if (result.ok || result.code === 'ACCEPTANCE_UNCONFIRMED') {
          setDecisionNeedsRefresh(true);
        } else {
          decisionStarted.current = false;
        }
      } catch {
        setDecisionNeedsRefresh(true);
        setError(t('messages.acceptUnconfirmed'));
      }
    });
  }

  function decline() {
    if (decisionStarted.current || (claimDecision && !claimDecision())) return;
    decisionStarted.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await declineMessageRequest(requestId);
        if (result.ok) {
          // The exact 204 is confirmed. Open an ordinary same-origin page; a blocked or
          // interrupted navigation leaves a link rather than a button that repeats the decline.
          const destination = '/messages/requests';
          setConfirmedPath(destination);
          try {
            window.location.assign(destination);
          } catch {
            /* ordinary link remains */
          }
          return;
        }
        if (result.code === 'DECLINE_UNCONFIRMED') {
          setDecisionNeedsRefresh(true);
          setError(t('messages.declineUnconfirmed'));
        } else {
          decisionStarted.current = false;
          setError(result.error ?? t('messages.declineFailed'));
        }
      } catch {
        setDecisionNeedsRefresh(true);
        setError(t('messages.declineUnconfirmed'));
      }
    });
  }

  if (confirmedPath) {
    return (
      <a href={confirmedPath} className="nx-btn-primary">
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
          disabled={isPending || decisionNeedsRefresh}
          className="nx-btn-danger px-12 text-xs"
        >
          {isPending ? t('messages.declining') : t('messages.declineYes')}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={isPending || decisionNeedsRefresh}
          className="nx-btn-ghost px-12 text-xs"
        >
          {t('common.cancel')}
        </button>
        {decisionNeedsRefresh ? (
          <a href={requestsPath} className="nx-btn-secondary px-12 text-xs">
            {t('messages.reloadRequests')}
          </a>
        ) : null}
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
        disabled={isPending || decisionNeedsRefresh}
        className="nx-btn-primary px-12 text-xs"
      >
        {isPending ? t('messages.accepting') : t('messages.acceptReply')}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={isPending || decisionNeedsRefresh}
        className="nx-btn-secondary px-12 text-xs"
      >
        {t('messages.decline')}
      </button>
      {decisionNeedsRefresh ? (
        <a href={requestsPath} className="nx-btn-secondary px-12 text-xs">
          {t('messages.reloadRequests')}
        </a>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
