'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { pinCommunityPost, unpinCommunityPost } from './pin-actions';

/**
 * Pin or unpin one community post. Rendered for owners and moderators only; the server refuses anybody else.
 *
 * Not optimistic. The pinned list is re-read from the server after the change (`router.refresh()`), because
 * the cap is server configuration — a post shown as pinned before the server agreed could be one it refused.
 */
export function PinButton({
  communityId,
  slug,
  postId,
  pinned,
}: {
  communityId: string;
  slug: string;
  postId: string;
  pinned: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = () => {
    setError(null);
    startTransition(async () => {
      const result = pinned
        ? await unpinCommunityPost(communityId, slug, postId)
        : await pinCommunityPost(communityId, slug, postId);
      if (!result.ok) {
        setError(
          result.code === 'TOO_MANY_PINS'
            ? t('communities.page.tooManyPins')
            : (result.error ?? t('communities.page.pinFailed')),
        );
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        onClick={run}
        disabled={pending}
        aria-label={pinned ? t('communities.page.unpinLabel') : t('communities.page.pinLabel')}
        className="nx-btn-ghost px-8 text-2xs"
      >
        <span aria-live="polite">
          {pending
            ? pinned
              ? t('communities.page.unpinning')
              : t('communities.page.pinning')
            : pinned
              ? t('communities.page.unpin')
              : t('communities.page.pin')}
        </span>
      </button>
      {error ? (
        <p role="alert" className="max-w-prose text-end text-2xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
