'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { revokeInvite } from './invite-actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';

/**
 * Revokes one link, after asking.
 *
 * Not optimistic: the owner row is notified only after the server confirms the revocation. Asks first because a revoked link cannot be revived — the owner would have to mint
 * and re-share a new one.
 */
export function RevokeInviteButton({
  inviteId,
  owner,
  cursor,
  onRevoked,
}: {
  inviteId: string;
  owner: { userId: string; binding: string };
  cursor?: string;
  onRevoked: () => void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [retired, setRetired] = useState(false);
  const locked = useRef(false);
  const retiredRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding, inviteId]);
  function retire() {
    retiredRef.current = true;
    if (!mounted.current) return;
    setRetired(true);
    setError(t('invites.revokeUnconfirmed'));
  }
  const revoke = () => {
    if (locked.current || retiredRef.current) return;
    locked.current = true;
    setError(null);
    const path = window.location.pathname + window.location.search;
    const current = () =>
      mounted.current && window.location.pathname + window.location.search === path;
    startTransition(async () => {
      try {
        const result = await revokeInvite(owner.userId, owner.binding, inviteId, cursor);
        if (!current()) return;
        if (result.ok) {
          if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
            retire();
            return;
          }
          if (!current()) return;
          setConfirming(false);
          onRevoked();
          return;
        }
        if (result.code === 'UNCONFIRMED') {
          retire();
          return;
        }
        setError(result.error ?? t('invites.revokeFailed'));
      } catch {
        retire();
      } finally {
        locked.current = false;
      }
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
            disabled={pending || retired}
            className="nx-btn-danger px-12 text-xs"
          >
            <span aria-live="polite">{pending ? t('invites.revoking') : t('invites.revoke')}</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={pending || retired}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={retired}
          onClick={() => setConfirming(true)}
          className="nx-btn-ghost px-12 text-xs text-danger hover:text-danger"
        >
          {t('invites.revoke')}
        </button>
      )}
      {retired ? (
        <a href="/settings/invites" className="nx-btn-secondary">
          {t('invites.reviewLinks')}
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
