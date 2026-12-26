'use client';

import { useLayoutEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { setPostArchived } from '@/app/_post/post-actions';
import { confirmedArchiveReceipt } from '@/lib/post-lifecycle-receipt';

/** A row is restored only on the exact current owner's unarchive receipt. */
export function ArchivedPostActions({
  postId,
  viewerId,
  authorPageId,
}: {
  postId: string;
  viewerId: string;
  authorPageId?: string;
}) {
  const t = useT();
  const current = useReactionViewer();
  const retired = useRef(false);
  if (current !== viewerId) retired.current = true;
  const ownerMatches = current === viewerId && !retired.current;
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const lock = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    [postId, viewerId],
  );
  function restore() {
    if (lock.current || pending || !ownerMatches || confirmed || unknown) return;
    lock.current = true;
    const visit = generation.current;
    setError(null);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof setPostArchived>>;
      try {
        result = await setPostArchived(postId, false, viewerId, authorPageId);
      } catch {
        if (generation.current !== visit || retired.current) return;
        setUnknown(true);
        setError(t('post.lifecycleUnconfirmed'));
        return;
      }
      if (generation.current !== visit || retired.current) return;
      if (
        result.ok &&
        confirmedArchiveReceipt(result.post, postId, viewerId, false, authorPageId)
      ) {
        setConfirmed(true);
        window.location.reload();
        return;
      }
      if (
        result.ok ||
        result.code === 'POST_LIFECYCLE_UNCONFIRMED' ||
        result.code === 'POST_LIFECYCLE_SCOPE_CHANGED'
      ) {
        setUnknown(true);
        setError(t('post.lifecycleUnconfirmed'));
        return;
      }
      lock.current = false;
      setError(result.error ?? t('post.errors.archiveFailed'));
    });
  }
  return (
    <div className="flex flex-col items-end gap-4">
      <button
        type="button"
        onClick={restore}
        disabled={pending || !ownerMatches || unknown || confirmed}
        className="nx-btn-secondary px-12 text-xs"
      >
        <span aria-live="polite">
          {pending
            ? t('archive.restoring')
            : confirmed
              ? t('post.unarchived')
              : t('post.unarchive')}
        </span>
      </button>
      {!ownerMatches || error ? (
        <p role="alert" className="text-xs text-danger">
          {!ownerMatches ? t('archive.loadError') : error}
        </p>
      ) : null}
      {!ownerMatches || unknown ? (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="nx-focusable underline text-xs"
        >
          {t('archive.reviewArchive')}
        </button>
      ) : null}
    </div>
  );
}
