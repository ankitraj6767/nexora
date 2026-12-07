'use client';

import { useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { revokeInvite } from './invite-actions';

/**
 * Revokes one link, after asking.
 *
 * Not optimistic: the owner row is notified only after the server confirms the revocation. Asks first because a revoked link cannot be revived — the owner would have to mint
 * and re-share a new one.
 */
export function RevokeInviteButton({
  inviteId,
  onRevoked,
}: {
  inviteId: string;
  onRevoked: () => void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const revoke = () => {
    setError(null);
    const path = window.location.pathname + window.location.search;
    startTransition(async () => {
      const result = await revokeInvite(inviteId);
      if (result.ok) {
        setConfirming(false);
        if (window.location.pathname + window.location.search === path) onRevoked();
        return;
      }
      setError(result.error ?? t('invites.revokeFailed'));
    });
  };

  return (
    <div className="space-y-8">
      {confirming ? (
        <div className="flex flex-wrap items-center gap-8">
          <p className="text-xs text-text">{t('invites.confirmRevoke')}</p>
          <button
            type="button"
            onClick={revoke}
            disabled={pending}
            className="nx-btn-danger px-12 text-xs"
          >
            <span aria-live="polite">{pending ? t('invites.revoking') : t('invites.revoke')}</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={pending}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="nx-btn-ghost px-12 text-xs text-danger hover:text-danger"
        >
          {t('invites.revoke')}
        </button>
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
