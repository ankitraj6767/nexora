'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { compactCount } from '@/lib/format';
import { setReaction } from '@/app/_post/post-actions';
import {
  reactionGlyph,
  reactionLabel,
  useReactionTypes,
  useReactionViewer,
} from '@/app/_post/reactions';
import {
  resolveReactionProjection,
  type ReactionSnapshot,
} from '../messages/[conversationId]/message-reaction-projection';

/** The reel's reaction is the exact visible companion post's reaction, not a second counter. */
export function ReelReaction({
  postId,
  viewerId,
  count,
  own,
}: {
  postId: string;
  viewerId?: string;
  count: number;
  own?: string;
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const types = useReactionTypes();
  const retired = useRef(false);
  if (activeViewer !== viewerId) retired.current = true;
  const current = Boolean(viewerId && activeViewer === viewerId && !retired.current);
  const source = { count, own: own ?? null };
  const sourceRef = useRef(source);
  useLayoutEffect(() => {
    sourceRef.current = { count, own: own ?? null };
  }, [count, own]);
  const [snapshot, setSnapshot] = useState<ReactionSnapshot | null>(null);
  const resolved = resolveReactionProjection(source, snapshot);
  if (resolved.retire) setSnapshot(null);
  const shown = current ? resolved.shown : { count, own: null };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const locked = useRef(false);
  const visit = useRef(0);
  useLayoutEffect(() => {
    if (!busy && !unknown) locked.current = false;
  }, [busy, unknown, snapshot, error]);
  useLayoutEffect(
    () => () => {
      visit.current += 1;
    },
    [postId, viewerId],
  );

  async function toggle() {
    if (
      !current ||
      !viewerId ||
      locked.current ||
      unknown ||
      (!shown.own && !types.includes('LIKE'))
    )
      return;
    const epoch = visit.current;
    const desired = shown.own ? null : 'LIKE';
    locked.current = true;
    setBusy(true);
    setError(null);
    const stillCurrent = () => !retired.current && visit.current === epoch;
    function unconfirmed() {
      setUnknown(true);
      setError(t('post.reactionUnconfirmed'));
    }
    try {
      const result = await setReaction(postId, desired, viewerId);
      if (!stillCurrent()) return;
      if (
        result.ok &&
        result.state &&
        Number.isSafeInteger(result.state.total) &&
        result.state.total >= 0 &&
        (result.state.ownReaction ?? null) === desired
      ) {
        setSnapshot({
          previous: [sourceRef.current, source, shown],
          receipt: { count: result.state.total, own: desired },
        });
      } else if (
        result.ok ||
        result.code === 'POST_REACTION_UNCONFIRMED' ||
        result.code === 'POST_REACTION_SCOPE_CHANGED'
      ) {
        unconfirmed();
      } else {
        setError(result.error ?? t('post.reactionFailed'));
      }
    } catch {
      if (stillCurrent()) unconfirmed();
    } finally {
      if (stillCurrent()) {
        setBusy(false);
      }
    }
  }

  return (
    <>
      <span>
        <span className="font-semibold text-text">{compactCount(shown.count)}</span>{' '}
        {t('reels.reactions')}
      </span>
      {current ? (
        <>
          <button
            type="button"
            disabled={busy || unknown || (!shown.own && !types.includes('LIKE'))}
            aria-pressed={Boolean(shown.own)}
            aria-label={shown.own ? t('post.removeReaction') : t('post.like')}
            className={`nx-btn-ghost px-12 ${shown.own ? 'text-accent' : ''}`}
            onClick={() => void toggle()}
          >
            <span aria-hidden="true">{shown.own ? reactionGlyph(t, shown.own) : '♡'}</span>{' '}
            {shown.own ? reactionLabel(t, shown.own) : t('post.like')}
          </button>
          {error ? (
            <span role="alert" className="text-danger">
              {error}
            </span>
          ) : null}
          {unknown ? (
            <a href={`/p/${postId}`} className="nx-btn-ghost px-12 underline">
              {t('post.reviewPost')}
            </a>
          ) : null}
        </>
      ) : null}
    </>
  );
}
