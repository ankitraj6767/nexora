'use client';

import { useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { unsavePost } from '../bookmark-actions';

/**
 * Removes a post from the caller's saved list.
 *
 * Not optimistic: removing an item from a list the user is reading should reflect the server's
 * agreement, not race ahead of it. Once the server confirms, the row collapses to a short
 * acknowledgement rather than vanishing silently — the same honesty the feed's hide affordance uses.
 */
export function UnsaveButton({ postId }: { postId: string }) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (removed) {
    return (
      <p className="text-xs text-text-muted" aria-live="polite">
        {t('saved.removed')}
      </p>
    );
  }

  function remove() {
    setError(null);
    startTransition(async () => {
      const result = await unsavePost(postId);
      if (result.ok) {
        setRemoved(true);
      } else {
        setError(result.error ?? t('saved.removeFailed'));
      }
    });
  }

  return (
    <div className="flex items-center gap-8">
      {error ? (
        <span role="alert" className="text-xs text-danger">
          {error}
        </span>
      ) : null}
      <button
        type="button"
        onClick={remove}
        disabled={isPending}
        className="nx-btn-ghost px-12 text-xs"
      >
        {isPending ? t('saved.removing') : t('common.remove')}
      </button>
    </div>
  );
}
