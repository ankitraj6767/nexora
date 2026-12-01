'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { approveCommunityPost, rejectCommunityPost } from '../../../communities/community-actions';

type ReviewScope = { communityId: string; slug: string; postId: string; href: string };

function sameRow(scope: ReviewScope | null, communityId: string, slug: string, postId: string) {
  return scope?.communityId === communityId && scope.slug === slug && scope.postId === postId;
}

/**
 * Approve / reject for one held post.
 *
 * <h2>Reject confirms; approve does not</h2>
 * Approving is additive and recoverable — the post can still be removed afterwards through the ordinary
 * moderation path. Rejecting deletes the post, and the author is not told, so a mis-tap silently destroys
 * something somebody wrote with no way for either party to discover what happened. That asymmetry is the whole
 * reason one asks and the other does not.
 *
 * <h2>Approve is idempotent server-side</h2>
 * Two moderators working the same queue will both press it, and the second call is a no-op rather than a second
 * fan-out. This view locks an in-flight approval immediately to avoid dispatching redundant writes while it
 * waits for the authoritative queue document.
 */
export function PostApprovalActions({
  communityId,
  slug,
  postId,
  authorName,
}: {
  communityId: string;
  slug: string;
  postId: string;
  authorName: string;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [rejection, setRejection] = useState<ReviewScope | null>(null);
  const recovered = useRef<ReviewScope | null>(null);
  const activeApproval = useRef<ReviewScope | null>(null);
  const [approval, setApproval] = useState<ReviewScope | null>(null);
  const approvalPending = sameRow(approval, communityId, slug, postId);
  const controlsLocked = isPending || approvalPending;
  const confirmed = rejection?.communityId === communityId && rejection.postId === postId;

  useEffect(
    () => () => {
      if (sameRow(activeApproval.current, communityId, slug, postId)) {
        activeApproval.current = null;
      }
    },
    [communityId, slug, postId],
  );

  useEffect(() => {
    // Normally revalidation removes this row. If a confirmed rejection leaves it mounted,
    // reconcile the same document once so the server, not this row, determines the whole queue.
    if (!confirmed || recovered.current === rejection || window.location.href !== rejection.href)
      return;
    recovered.current = rejection;
    window.location.reload();
  }, [confirmed, rejection]);

  function approvalInThisRow() {
    return sameRow(activeApproval.current, communityId, slug, postId);
  }

  async function approve() {
    if (activeApproval.current || isPending) return;
    const scope = { communityId, slug, postId, href: window.location.href };
    activeApproval.current = scope;
    setApproval(scope);
    setError(null);
    const isCurrent = () => activeApproval.current === scope && window.location.href === scope.href;
    let accepted = false;
    try {
      const result = await approveCommunityPost(communityId, slug, postId);
      if (!isCurrent()) return;
      if (result.ok === true) {
        // The acknowledgement is deliberately separate from Flight revalidation. Read the
        // canonical authorized queue once without asking the pending transition to commit it.
        accepted = true;
        window.location.reload();
      } else {
        setError(result.error ?? t('communities.actionFailed'));
      }
    } catch {
      if (isCurrent()) {
        // A failed document readback does not make an accepted approval safe to repeat.
        setError(t(accepted ? 'communityModeration.posts.loadError' : 'communities.actionFailed'));
      }
    } finally {
      if (!accepted && activeApproval.current === scope) {
        activeApproval.current = null;
        setApproval(null);
      }
    }
  }

  function reject() {
    if (approvalInThisRow()) return;
    const receipt = { communityId, slug, postId, href: window.location.href };
    setError(null);
    startTransition(async () => {
      const result = await rejectCommunityPost(communityId, slug, postId);
      if (result.ok) {
        setConfirming(false);
        setRejection(receipt);
      } else {
        setError(result.error ?? t('communities.actionFailed'));
      }
    });
  }

  if (confirmed) return null;

  if (confirming) {
    return (
      <div className="space-y-8 rounded-md border border-danger p-12">
        <p className="text-2xs text-text">
          {t('communityModeration.posts.rejectConfirm', { name: authorName })}
        </p>
        <div className="flex items-center gap-8">
          <button
            type="button"
            onClick={reject}
            disabled={controlsLocked}
            className="nx-btn-danger px-12 text-xs"
          >
            {isPending
              ? t('communityModeration.posts.rejecting')
              : t('communityModeration.posts.reject')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!approvalInThisRow()) setConfirming(false);
            }}
            disabled={controlsLocked}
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
        onClick={() => void approve()}
        disabled={controlsLocked}
        className="nx-btn-primary px-12 text-xs"
      >
        {approvalPending
          ? t('communityModeration.posts.publishing')
          : t('communityModeration.approve')}
      </button>
      <button
        type="button"
        onClick={() => {
          if (!approvalInThisRow()) setConfirming(true);
        }}
        disabled={controlsLocked}
        className="nx-btn-secondary px-12 text-xs"
      >
        {t('communityModeration.posts.reject')}
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
