'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import type { PostView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { PostCard } from '../PostCard';
import { notInterestedInPost } from './discover-actions';
import type { OwnListScope } from '../settings/own-list-scope';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';

/**
 * One recommended post, with "Not interested".
 *
 * Not optimistic, like every other removal on this screen: the card is replaced by the confirmation only after the
 * server recorded the signal, because the signal is what keeps the author out of recommended posts next time — a
 * card that vanished on a failed request would promise a suppression that never happened. The confirmation says
 * what the control actually does (this author, for a while), not that the post is gone forever.
 */
export function RecommendedPost({ post, owner }: { post: PostView; owner: OwnListScope | null }) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [retired, setRetired] = useState(false);
  const lock = useRef(false),
    retiredRef = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner?.userId, owner?.binding, post.id]);
  function retire() {
    retiredRef.current = true;
    if (mounted.current) {
      setRetired(true);
      setError(t('discover.suggestionUnconfirmed'));
    }
  }
  function dismiss() {
    if (!owner || lock.current || retiredRef.current || dismissed) return;
    lock.current = true;
    setError(null);
    const path = window.location.pathname;
    const current = () => mounted.current && window.location.pathname === path;
    startTransition(async () => {
      try {
        const result = await notInterestedInPost(owner, post.id);
        if (!current()) return;
        if (!result.ok || !(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
          retire();
          return;
        }
        if (!current()) return;
        retiredRef.current = true;
        setDismissed(true);
      } catch {
        if (current()) retire();
      } finally {
        lock.current = false;
      }
    });
  }
  if (retired || !owner)
    return (
      <div role="alert" className="nx-card p-16 text-sm">
        <p>{error ?? t('discover.suggestionUnconfirmed')}</p>
        <a href="/discover" className="nx-btn-secondary mt-8">
          {t('discover.reviewSuggestions')}
        </a>
      </div>
    );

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
          onClick={dismiss}
          className="nx-btn-ghost min-h-tap px-12 text-xs"
        >
          {t('discover.notInterested')}
        </button>
      </div>
    </div>
  );
}
