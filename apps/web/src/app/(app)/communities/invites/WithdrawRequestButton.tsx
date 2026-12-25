'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { withdrawJoinRequest } from '../community-actions';

/** An explicit, reversible own withdrawal. Unknown/terminal decisions reconcile the current tray without replay. */
export function WithdrawRequestButton({
  requestId,
  viewerId,
}: {
  requestId: string;
  viewerId: string;
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [isPending, startTransition] = useTransition();
  const lock = useRef(false);
  function withdraw() {
    if (lock.current || unconfirmed) return;
    lock.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await withdrawJoinRequest(requestId, viewerId);
        if (result.ok) window.location.replace('/communities/invites');
        else if (
          result.code === 'COMMUNITY_DECISION_UNCONFIRMED' ||
          result.code?.startsWith('COMMUNITY_SCOPE_')
        )
          setUnconfirmed(true);
        else {
          setError(result.error ?? t('communities.actionFailed'));
          lock.current = false;
        }
      } catch {
        setUnconfirmed(true);
      }
    });
  }
  if (unconfirmed)
    return (
      <div role="alert" className="min-w-0 max-w-full space-y-4 text-xs text-text">
        <p>{t('communities.invites.decisionUnconfirmed')}</p>
        <a href="/communities/invites" className="nx-btn-secondary">
          {t('communities.invites.reviewInvitations')}
        </a>
      </div>
    );
  return (
    <div className="min-w-0 text-end">
      <button
        type="button"
        onClick={withdraw}
        disabled={isPending}
        className="nx-btn-ghost px-12 text-xs"
      >
        {isPending ? t('communities.invites.withdrawing') : t('communities.invites.withdraw')}
      </button>
      {error ? (
        <p role="alert" className="text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
