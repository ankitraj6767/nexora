'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { approveCommunityPost, rejectCommunityPost } from '../../../communities/community-actions';

type RejectionReceipt = { communityId: string; postId: string; href: string };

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
 * fan-out. So there is deliberately no client-side guard against a double tap: the server owns that, and a
 * client-side one would give a false sense that it mattered.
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
  const router = useRouter();
  const [rejection, setRejection] = useState<RejectionReceipt | null>(null);
  const recovered = useRef<RejectionReceipt | null>(null);
  const confirmed = rejection?.communityId === communityId && rejection.postId === postId;

  useEffect(() => {
    // Normally revalidation removes this row. If a confirmed rejection leaves it mounted,
    // reconcile the same document once so the server, not this row, determines the whole queue.
    if (!confirmed || recovered.current === rejection || window.location.href !== rejection.href)
      return;
    recovered.current = rejection;
    window.location.reload();
  }, [confirmed, rejection]);

  function run(action: () => Promise<{ ok: boolean; error?: string }>, receipt?: RejectionReceipt) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setConfirming(false);
        if (receipt) setRejection(receipt);
        else router.refresh();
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
            onClick={() =>
              run(() => rejectCommunityPost(communityId, slug, postId), {
                communityId,
                postId,
                href: window.location.href,
              })
            }
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            {isPending
              ? t('communityModeration.posts.rejecting')
              : t('communityModeration.posts.reject')}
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
        onClick={() => run(() => approveCommunityPost(communityId, slug, postId))}
        disabled={isPending}
        className="nx-btn-primary px-12 text-xs"
      >
        {isPending ? t('communityModeration.posts.publishing') : t('communityModeration.approve')}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={isPending}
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
