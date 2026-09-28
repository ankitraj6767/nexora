'use client';

import { useOptimistic, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { followPage, unfollowPage } from '../pages-actions';

/**
 * Follow / unfollow a page.
 *
 * Optimistic — following a page is trivially reversible and the server calls are idempotent, so the
 * label flips immediately and rolls back if the action rejects. The initial state comes from the
 * server-rendered `viewerFollows`, so this is correct on first paint rather than assumed.
 */
export function FollowPageButton({ pageId, following }: { pageId: string; following: boolean }) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useOptimistic(following, (_, next: boolean) => next);

  function toggle() {
    setError(null);
    const next = !optimistic;
    startTransition(async () => {
      setOptimistic(next);
      const result = next ? await followPage(pageId) : await unfollowPage(pageId);
      if (!result.ok) {
        setError(result.error ?? t('pages.actionError'));
      }
    });
  }

  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        onClick={toggle}
        disabled={isPending}
        aria-pressed={optimistic}
        className={optimistic ? 'nx-btn-secondary' : 'nx-btn-primary'}
      >
        {optimistic ? t('pages.following') : t('pages.follow')}
      </button>
      {error ? (
        <span role="alert" className="text-xs text-danger">
          {error}
        </span>
      ) : null}
    </div>
  );
}
