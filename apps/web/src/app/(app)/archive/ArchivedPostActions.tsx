'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { setPostArchived } from '@/app/_post/post-actions';

/**
 * "Restore" on an archived row. Not optimistic: the row leaves the list when the server has put the post back in
 * its audience and the page re-renders, and a refusal keeps it here with the server's reason.
 */
export function ArchivedPostActions({ postId }: { postId: string }) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function restore() {
    setError(null);
    startTransition(async () => {
      const result = await setPostArchived(postId, false);
      if (result.ok) {
        router.refresh();
      } else {
        setError(result.error ?? t('post.errors.archiveFailed'));
      }
    });
  }

  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        onClick={restore}
        disabled={isPending}
        className="nx-btn-secondary px-12 text-xs"
      >
        <span aria-live="polite">{isPending ? t('archive.restoring') : t('post.unarchive')}</span>
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
