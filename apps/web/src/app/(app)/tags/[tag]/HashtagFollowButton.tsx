'use client';

import { useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { setHashtagFollow } from './hashtag-actions';

/**
 * Follow / unfollow for one tag, starting from the summary's `following`.
 *
 * Not optimistic: the state changes when the server has answered, and to what it answered. `aria-pressed`
 * carries the state, so the name stays "Follow #tag" in both states and a screen reader hears "pressed" /
 * "not pressed" rather than a label that swaps under the focus. The visible line beside it says the same for
 * sighted readers.
 */
export function HashtagFollowButton({
  tag,
  initialFollowing,
}: {
  tag: string;
  initialFollowing: boolean;
}) {
  const t = useT();
  const [following, setFollowing] = useState(initialFollowing);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle() {
    if (pending) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await setHashtagFollow(tag, !following);
      if (result.ok) {
        setFollowing(result.following);
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        onClick={toggle}
        aria-pressed={following}
        aria-disabled={pending}
        className={following ? 'nx-btn-secondary px-16' : 'nx-btn-primary px-16'}
      >
        {following ? <span aria-hidden="true">✓</span> : null}
        {t('tags.follow')}
        <span className="sr-only"> #{tag}</span>
      </button>
      {following ? <p className="text-xs text-text-muted">{t('tags.youFollow', { tag })}</p> : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
