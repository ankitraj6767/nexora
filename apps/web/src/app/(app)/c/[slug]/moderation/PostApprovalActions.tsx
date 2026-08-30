'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { approveCommunityPost, rejectCommunityPost } from '../../../communities/community-actions';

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
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setConfirming(false);
        // The row leaves the queue as part of the action's revalidation, so there is no confirmation to keep
        // here — the same constraint that made an in-place label impossible on the join-request queue.
        router.refresh();
      } else {
        setError(result.error ?? 'That did not work.');
      }
    });
  }

  if (confirming) {
    return (
      <div className="space-y-8 rounded-md border border-danger p-12">
        <p className="text-2xs text-text">
          Reject this post? It is deleted rather than hidden, {authorName} is not notified, and it
          cannot be recovered. It will simply leave their list of posts awaiting review.
        </p>
        <div className="flex items-center gap-8">
          <button
            type="button"
            onClick={() => run(() => rejectCommunityPost(communityId, slug, postId))}
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            {isPending ? 'Rejecting…' : 'Reject'}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            Cancel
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
        {isPending ? 'Publishing…' : 'Approve'}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        disabled={isPending}
        className="nx-btn-secondary px-12 text-xs"
      >
        Reject
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
