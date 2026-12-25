'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { acceptMessageRequest, declineMessageRequest } from '../messaging-actions';
import { confirmedRequestDestination } from '../confirmed-request-destination';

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
  conversationId,
  senderName,
}: {
  requestId: string;
  conversationId: string;
  senderName: string;
}) {
  const t = useT();
  // Reconciliation must reread the authenticated tray in a fresh document.
  const requestsPath = '/messages/requests';
  const [error, setError] = useState<string | null>(null);
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const [confirmedPath, setConfirmedPath] = useState<string | null>(null);
  const [decisionNeedsRefresh, setDecisionNeedsRefresh] = useState(false);
  const decisionStarted = useRef(false);
  const [isPending, startTransition] = useTransition();

  function accept() {
    if (decisionStarted.current) return;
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
    if (decisionStarted.current) return;
    decisionStarted.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await declineMessageRequest(requestId);
        if (result.ok) {
          // The exact 204 is confirmed. Open an ordinary same-origin page; a blocked or
          // interrupted navigation leaves a link rather than a button that repeats the decline.
          const destination = '/messages';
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

  return (
    <div className="nx-card space-y-12 p-16">
      <div>
        <h2 className="text-sm font-semibold text-text">{t('messages.requestHeading')}</h2>
        <p className="mt-4 text-xs text-text-muted">
          {t('messages.requestLead', { name: senderName })}
        </p>
      </div>

      {confirmingDecline ? (
        <div className="space-y-8 rounded-md border border-danger p-12">
          <p className="text-xs text-text">{t('messages.declineConfirm')}</p>
          <div className="flex items-center gap-8">
            <button
              type="button"
              onClick={decline}
              disabled={isPending || decisionNeedsRefresh}
              className="nx-btn-danger px-12 text-xs"
            >
              {isPending ? t('messages.declining') : t('messages.decline')}
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDecline(false)}
              disabled={isPending || decisionNeedsRefresh}
              className="nx-btn-ghost px-12 text-xs"
            >
              {t('messages.goBack')}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-8">
          <button
            type="button"
            onClick={accept}
            disabled={isPending || decisionNeedsRefresh}
            className="nx-btn-primary"
          >
            {isPending ? t('messages.accepting') : t('messages.acceptReply')}
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDecline(true)}
            disabled={isPending || decisionNeedsRefresh}
            className="nx-btn-secondary"
          >
            {t('messages.decline')}
          </button>
          {/*
            Deliberately not a "Block" button. Blocking is the right tool for harassment and it exists on
            the profile, but putting it beside a first-contact decision frames every stranger as a threat
            and makes the harsher action the same single click as the ordinary one.
          */}
        </div>
      )}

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
