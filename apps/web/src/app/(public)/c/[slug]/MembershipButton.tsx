'use client';

import { useRef, useState, useTransition } from 'react';
import type { CommunityView } from '@/lib/types';
import { viewerStanding } from '@/lib/communities';
import { useT } from '@/i18n/client';
import { joinCommunity, leaveCommunity } from '@/app/(app)/communities/community-actions';

/** Membership follows an exact own receipt and a fresh authorized document, never an optimistic or
 * guessed join/request result. Unknown outcomes require review, not a second write. */
export function MembershipButton({
  community,
  viewerId,
}: {
  community: CommunityView;
  viewerId?: string;
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [review, setReview] = useState<'unconfirmed' | 'JOINED' | 'REQUESTED' | 'LEFT' | null>(
    null,
  );
  const lock = useRef(false);
  const standing = viewerStanding(community);
  const href = `/c/${encodeURIComponent(community.slug)}`;

  function change(leave: boolean) {
    if (!viewerId || lock.current || review) return;
    lock.current = true;
    setError(null);
    startTransition(async () => {
      try {
        if (leave) {
          const result = await leaveCommunity(community.id, viewerId);
          if (result.ok) {
            setReview('LEFT');
            // A private community is deliberately unreadable after leaving.
            try {
              if (community.visibility === 'PRIVATE') window.location.assign('/communities');
              else window.location.reload();
            } catch {
              /* Keep confirmed receipt and ordinary review link. */
            }
          } else if (
            result.code === 'COMMUNITY_DECISION_UNCONFIRMED' ||
            result.code?.startsWith('COMMUNITY_SCOPE_')
          )
            setReview('unconfirmed');
          else {
            setError(result.error ?? t('communities.membership.leaveError'));
            lock.current = false;
          }
        } else {
          const result = await joinCommunity(community.id, viewerId);
          if (result.ok && (result.state === 'JOINED' || result.state === 'REQUESTED')) {
            setReview(result.state);
            try {
              window.location.reload();
            } catch {
              /* Keep confirmed receipt and ordinary review link. */
            }
          } else if (
            result.ok ||
            result.code === 'COMMUNITY_DECISION_UNCONFIRMED' ||
            result.code?.startsWith('COMMUNITY_SCOPE_')
          )
            setReview('unconfirmed');
          else {
            setError(result.error ?? t('communities.membership.joinError'));
            lock.current = false;
          }
        }
      } catch {
        setReview('unconfirmed');
      }
    });
  }

  if (review)
    return (
      <div className="max-w-xs shrink-0 space-y-4 text-end text-xs">
        {review === 'JOINED' ? (
          <p role="status">{t('communities.membership.joined')}</p>
        ) : review === 'REQUESTED' ? (
          <p role="status">{t('communities.membership.requested')}</p>
        ) : review === 'unconfirmed' ? (
          <p role="alert" className="text-danger">
            {t('communities.membership.unconfirmed')}
          </p>
        ) : null}
        <a
          href={review === 'LEFT' && community.visibility === 'PRIVATE' ? '/communities' : href}
          className="nx-btn-secondary"
        >
          {t('communities.membership.reviewCommunity')}
        </a>
      </div>
    );

  if (standing === 'banned') return null;
  if (standing === 'quarantined')
    return (
      <p className="shrink-0 text-xs text-text-subtle">{t('communities.membership.paused')}</p>
    );
  if (standing === 'pending')
    return (
      <div className="shrink-0 text-end">
        <p aria-live="polite" className="text-xs text-text-muted">
          {t('communities.membership.requested')}
        </p>
        <p className="text-xs font-medium text-text">{t('communities.requestWaiting')}</p>
        <a href="/communities/invites" className="nx-focusable text-2xs text-text-subtle underline">
          {t('communities.membership.manageFromCommunities')}
        </a>
      </div>
    );
  if (standing === 'member')
    return (
      <div className="max-w-xs shrink-0 space-y-4 text-end">
        <p aria-live="polite" className="text-xs text-text-muted">
          {t('communities.membership.joined')}
        </p>
        {confirmingLeave ? (
          <div className="space-y-4 rounded-md border border-danger p-8">
            <p className="text-2xs text-text">
              {t('communities.membership.leaveConfirm')}
              {community.approvalRequired ? ` ${t('communities.membership.leaveReview')}` : ''}
            </p>
            <div className="flex flex-wrap items-center justify-end gap-4">
              <button
                type="button"
                onClick={() => change(true)}
                disabled={isPending || !viewerId}
                className="nx-btn-danger px-12 text-xs"
              >
                {isPending
                  ? t('communities.membership.leaving')
                  : t('communities.membership.leave')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmingLeave(false);
                  setError(null);
                }}
                disabled={isPending}
                className="nx-btn-ghost px-12 text-xs"
              >
                {t('communities.membership.stay')}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmingLeave(true)}
            disabled={!viewerId}
            className="nx-btn-secondary"
          >
            {t('communities.membership.leave')}
          </button>
        )}
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  return (
    <div className="shrink-0 text-end">
      <button
        type="button"
        onClick={() => change(false)}
        disabled={isPending || !viewerId}
        className="nx-btn-primary"
      >
        {isPending
          ? t('communityModeration.members.working')
          : community.approvalRequired
            ? t('communities.membership.askToJoin')
            : t('communities.membership.join')}
      </button>
      {error ? (
        <p role="alert" className="mt-4 max-w-xs text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
