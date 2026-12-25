'use client';

import { useLayoutEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { unsavePost } from '../bookmark-actions';

/** Exact own removal acknowledgment; a lost receipt leaves the row for read-only review. */
export function UnsaveButton({ postId, viewerId }: { postId: string; viewerId: string }) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const retired = useRef(false);
  if (activeViewer !== viewerId) retired.current = true;
  const ownerMatches = activeViewer === viewerId && !retired.current;
  const [isPending, startTransition] = useTransition();
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const lock = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    [viewerId, postId],
  );

  if (removed && ownerMatches) {
    return (
      <p className="text-xs text-text-muted" aria-live="polite">
        {t('saved.removed')}
      </p>
    );
  }
  function remove() {
    if (!ownerMatches || lock.current || unknown || isPending) return;
    lock.current = true;
    const visit = generation.current;
    setError(null);
    startTransition(async () => {
      try {
        const result = await unsavePost(postId, viewerId);
        if (generation.current !== visit || retired.current) return;
        if (result.ok) {
          setRemoved(true);
          return;
        }
        if (result.code === 'BOOKMARK_UNCONFIRMED' || result.code === 'BOOKMARK_SCOPE_CHANGED') {
          setUnknown(true);
          setError(t('saved.changeUnconfirmed'));
          return;
        }
        lock.current = false;
        setError(result.error ?? t('saved.removeFailed'));
      } catch {
        if (generation.current !== visit || retired.current) return;
        setUnknown(true);
        setError(t('saved.changeUnconfirmed'));
      }
    });
  }
  return (
    <div className="flex items-center gap-8">
      {!ownerMatches || error ? (
        <span role="alert" className="text-xs text-danger">
          {!ownerMatches ? t('saved.statusUnavailable') : error}
        </span>
      ) : null}
      {!ownerMatches || unknown ? (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="nx-btn-ghost px-12 text-xs underline"
        >
          {t('saved.reviewSaved')}
        </button>
      ) : null}
      <button
        type="button"
        onClick={remove}
        disabled={isPending || unknown || !ownerMatches}
        className="nx-btn-ghost px-12 text-xs"
      >
        {isPending ? t('saved.removing') : t('common.remove')}
      </button>
    </div>
  );
}
