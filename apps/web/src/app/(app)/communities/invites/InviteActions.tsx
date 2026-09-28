'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { acceptInvite, declineInvite } from '../community-actions';

/**
 * Accept / decline one community invitation.
 *
 * <h2>Declining is permanent, and for everybody</h2>
 * Worth a confirmation and worth spelling out. The uniqueness key on an invitation is (community, invitee) and
 * does **not** include the inviter — so once somebody declines, no member of that community can invite them again.
 * That is the anti-nag rule, and it is stronger than people expect from the word "decline": this is not "not now".
 *
 * The inviter is not told either way, which is also stated. A declined notification is a prompt to try again by
 * another route, and it puts a rejection in front of somebody who may respond to it.
 *
 * On accept the row is navigated away from rather than relabelled, because accepting means joining and the useful
 * next screen is the community itself. The same `revalidatePath`-unmounts-the-row constraint applies here as on
 * the message-request queue, so an in-place confirmation could not survive anyway.
 */
export function InviteActions({
  inviteId,
  communitySlug,
}: {
  inviteId: string;
  communitySlug: string;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  if (confirming) {
    return (
      <div className="space-y-8 rounded-md border border-danger p-12">
        <p className="text-2xs text-text">{t('communities.invites.declineConfirm')}</p>
        <div className="flex flex-wrap items-center gap-8">
          <button
            type="button"
            onClick={() => {
              setError(null);
              startTransition(async () => {
                const result = await declineInvite(inviteId);
                if (result.ok) {
                  router.refresh();
                } else {
                  setError(result.error ?? t('communities.actionFailed'));
                }
              });
            }}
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
  }

  return (
    <div className="flex flex-wrap items-center gap-8">
      <button
        type="button"
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await acceptInvite(inviteId);
            if (result.ok) {
              router.push(`/c/${communitySlug}`);
            } else {
              // Includes a ban applied since the invitation was sent, and the community having closed. Both are
              // re-checked at accept time rather than only when the invitation was created.
              setError(result.error ?? t('communities.invites.acceptError'));
            }
          });
        }}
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
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
