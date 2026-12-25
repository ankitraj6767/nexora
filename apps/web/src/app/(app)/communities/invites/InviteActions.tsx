'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { acceptInvite, declineInvite } from '../community-actions';

/** Confirmed own decision; declining is permanent and silent. Unknown outcomes can only be reviewed. */
export function InviteActions({
  inviteId,
  communitySlug,
  viewerId,
}: {
  inviteId: string;
  communitySlug: string;
  viewerId: string;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [isPending, startTransition] = useTransition();
  const lock = useRef(false);
  function decide(accept: boolean) {
    if (lock.current || unconfirmed) return;
    lock.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = accept
          ? await acceptInvite(inviteId, viewerId)
          : await declineInvite(inviteId, viewerId);
        if (result.ok) {
          if (accept) {
            const href = /^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$/.test(communitySlug)
              ? `/c/${communitySlug}`
              : '/communities';
            window.location.assign(href);
          } else window.location.replace('/communities/invites');
        } else if (
          result.code === 'COMMUNITY_DECISION_UNCONFIRMED' ||
          result.code?.startsWith('COMMUNITY_SCOPE_')
        ) {
          setUnconfirmed(true);
        } else {
          setError(
            result.error ??
              t(accept ? 'communities.invites.acceptError' : 'communities.actionFailed'),
          );
          lock.current = false;
        }
      } catch {
        setUnconfirmed(true);
      }
    });
  }
  if (unconfirmed)
    return (
      <div role="alert" className="space-y-4 rounded-md border border-border p-8 text-xs text-text">
        <p>{t('communities.invites.decisionUnconfirmed')}</p>
        <a href="/communities/invites" className="nx-btn-secondary">
          {t('communities.invites.reviewInvitations')}
        </a>
      </div>
    );
  if (confirming)
    return (
      <div className="space-y-8 rounded-md border border-danger p-12">
        <p className="text-2xs text-text">{t('communities.invites.declineConfirm')}</p>
        <div className="flex flex-wrap items-center gap-8">
          <button
            type="button"
            onClick={() => decide(false)}
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            {isPending ? t('communities.invites.declining') : t('communities.invites.yesDecline')}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-2xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-8">
      <button
        type="button"
        onClick={() => decide(true)}
        disabled={isPending}
        className="nx-btn-primary px-12 text-xs"
      >
        {isPending ? t('communities.invites.joining') : t('communities.invites.accept')}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={isPending}
        className="nx-btn-secondary px-12 text-xs"
      >
        {t('communities.invites.decline')}
      </button>
      {error ? (
        <p role="alert" className="w-full text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
