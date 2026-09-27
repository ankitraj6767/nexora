'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { removeAnnouncement } from '@/app/(app)/communities/community-actions';

/**
 * Removing an announcement. Moderators and owners only.
 *
 * Confirmed, because it is irreversible and visible to the whole community — and because the 20-per-community cap
 * means moderators will reach for this to make room, which is exactly the situation where a mis-tap deletes the
 * wrong one.
 *
 * There is no edit. The API offers none, so an edit control would be invented functionality; a moderator changes
 * an announcement by removing it and posting again, which this pair supports honestly.
 */
export function AnnouncementActions({
  communityId,
  slug,
  announcementId,
}: {
  communityId: string;
  slug: string;
  announcementId: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  if (confirming) {
    return (
      <div className="mt-8 space-y-4 rounded-md border border-danger p-8">
        <p className="text-2xs text-text">Remove this announcement for everybody?</p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => {
              setError(null);
              startTransition(async () => {
                const result = await removeAnnouncement(communityId, slug, announcementId);
                if (result.ok) {
                  router.refresh();
                } else {
                  setError(result.error ?? 'That did not work.');
                }
              });
            }}
            disabled={isPending}
            className="nx-btn-danger px-8 text-2xs"
          >
            {isPending ? 'Removing…' : 'Remove'}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isPending}
            className="nx-btn-ghost px-8 text-2xs"
          >
            Keep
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
    <button
      type="button"
      onClick={() => setConfirming(true)}
      className="nx-focusable mt-8 rounded-sm text-2xs text-danger hover:underline"
    >
      Remove
    </button>
  );
}
