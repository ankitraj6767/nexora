'use client';
import { useState, useTransition } from 'react';
import type { PostView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { PostCard } from '../PostCard';
import { notInterestedInPost } from './discover-actions';

/**
 * One recommended post, with "Not interested".
 *
 * Not optimistic, like every other removal on this screen: the card is replaced by the confirmation only after the
 * server recorded the signal, because the signal is what keeps the author out of recommended posts next time — a
 * card that vanished on a failed request would promise a suppression that never happened. The confirmation says
 * what the control actually does (this author, for a while), not that the post is gone forever.
 */
export function RecommendedPost({ post }: { post: PostView }) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) {
    return (
      <div className="nx-card p-16 text-sm text-text-muted" aria-live="polite">
        {t('discover.postNotInterestedDone')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PostCard post={post} />
      <div className="flex items-center justify-end gap-8">
        {error ? (
          <p role="alert" className="text-2xs text-danger">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          disabled={isPending}
          aria-label={t('discover.postNotInterestedLabel')}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const result = await notInterestedInPost(post.id);
              if (result.ok) {
                setDismissed(true);
              } else {
                setError(result.error ?? t('discover.postNotInterestedError'));
              }
            });
          }}
          className="nx-btn-ghost min-h-tap px-12 text-xs"
        >
          {t('discover.notInterested')}
        </button>
      </div>
    </div>
  );
}
