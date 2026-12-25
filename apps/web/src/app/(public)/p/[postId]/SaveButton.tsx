'use client';

import { useLayoutEffect, useRef, useState, useTransition } from 'react';
import { savePost, unsavePost } from '@/app/(app)/bookmark-actions';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';

/** The initial value is the signed-in viewer's private PostView projection, never inferred false. */
export function SaveButton({
  postId,
  viewerId,
  initialSaved,
}: {
  postId: string;
  viewerId: string;
  initialSaved?: boolean;
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const retired = useRef(false);
  if (activeViewer !== viewerId) retired.current = true;
  const ownerMatches = activeViewer === viewerId && !retired.current;
  const source = typeof initialSaved === 'boolean' ? initialSaved : undefined;
  const [projection, setProjection] = useState<{ source?: boolean; saved?: boolean }>({
    source,
    saved: source,
  });
  if (projection.source !== source) setProjection({ source, saved: source });
  const saved = projection.source === source ? projection.saved : source;
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const locked = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current += 1;
    },
    [viewerId, postId],
  );

  function toggle() {
    if (!ownerMatches || saved === undefined || unknown || isPending || locked.current) return;
    locked.current = true;
    const visit = generation.current;
    const next = !saved;
    setError(null);
    startTransition(async () => {
      try {
        const result = next ? await savePost(postId, viewerId) : await unsavePost(postId, viewerId);
        if (generation.current !== visit || retired.current) return;
        if (result.ok) {
          setProjection({ source, saved: next });
          locked.current = false;
          return;
        }
        if (result.code === 'BOOKMARK_UNCONFIRMED' || result.code === 'BOOKMARK_SCOPE_CHANGED') {
          setUnknown(true);
          setError(t('saved.changeUnconfirmed'));
          return;
        }
        locked.current = false;
        setError(result.error ?? t('post.actionFailed'));
      } catch {
        if (generation.current !== visit || retired.current) return;
        setUnknown(true);
        setError(t('saved.changeUnconfirmed'));
      }
    });
  }
  const unavailable = !ownerMatches || saved === undefined;
  return (
    <>
      {unavailable || error ? (
        <span role="alert" className="text-xs text-danger">
          {unavailable ? t('saved.statusUnavailable') : error}
        </span>
      ) : null}
      {unavailable || unknown ? (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="nx-btn-ghost px-12 text-xs underline"
        >
          {t('post.reviewPost')}
        </button>
      ) : null}
      <button
        type="button"
        onClick={toggle}
        disabled={isPending || unknown || unavailable}
        aria-pressed={unavailable || unknown ? undefined : saved}
        className={`nx-btn-ghost px-12 text-xs ${saved && !unavailable && !unknown ? 'text-accent' : ''}`}
      >
        {saved && !unavailable && !unknown ? t('post.savedState') : t('common.save')}
      </button>
    </>
  );
}
