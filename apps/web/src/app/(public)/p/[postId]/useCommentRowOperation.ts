'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import type { ActionResult } from '@/app/(app)/actions';
import type { CommentView, ReactionState } from '@/lib/types';

type ReactionProjection = { count: number; own: string | null };
type ReactionSnapshot = { previous: ReactionProjection[]; receipt: ReactionProjection };
function same(a: ReactionProjection, b: ReactionProjection) {
  return a.count === b.count && a.own === b.own;
}

/** Authoritative acknowledgment retires the local receipt; delayed known source values may not
 * overwrite a confirmed count. Any genuinely different authorized source wins immediately.
 */
export function resolveCommentReaction(
  source: ReactionProjection,
  snapshot: ReactionSnapshot | null,
): { shown: ReactionProjection; retire: boolean } {
  if (!snapshot) return { shown: source, retire: false };
  if (
    same(source, snapshot.receipt) ||
    !snapshot.previous.some((previous) => same(source, previous))
  )
    return { shown: source, retire: true };
  return { shown: snapshot.receipt, retire: false };
}

export function useCommentReaction(comment: CommentView) {
  const source = { count: comment.reactionCount, own: comment.viewerReaction ?? null };
  const [snapshot, setSnapshot] = useState<ReactionSnapshot | null>(null);
  const { shown, retire } = resolveCommentReaction(source, snapshot);
  if (retire) setSnapshot(null);
  function accept(state: ReactionState) {
    const receipt = { count: state.total, own: state.ownReaction ?? null };
    setSnapshot({
      previous: [...(!retire ? (snapshot?.previous ?? []) : []).slice(-12), source, shown],
      receipt,
    });
  }
  return { reaction: shown, accept };
}

/** Real write receipt only, with a synchronous lock and operation-local busy state. Unknown stays
 * review-only, while a definite refusal is retryable without claiming a mutation happened.
 */
export function useCommentRowOperation(postId: string, commentId: string, viewerId?: string) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const mounted = useRef(false);
  const retired = useRef(false);
  const initial = useRef({ postId, commentId, viewerId });
  if (
    activeViewer !== viewerId ||
    initial.current.postId !== postId ||
    initial.current.commentId !== commentId ||
    initial.current.viewerId !== viewerId
  )
    retired.current = true;
  const ownerMatches = !!viewerId && activeViewer === viewerId && !retired.current;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  function run<T extends ActionResult>(
    action: () => Promise<T>,
    onConfirmed: (receipt: T) => void,
  ) {
    if (!ownerMatches || lock.current || unconfirmed) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const result = await action();
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          lock.current = false;
          try {
            onConfirmed(result);
          } catch {
            /* Receipt was confirmed; presentation cannot change that fact. */
          }
          return;
        }
        if (
          result.code === 'COMMENT_WRITE_UNCONFIRMED' ||
          result.code === 'COMMENT_SCOPE_CHANGED'
        ) {
          setUnconfirmed(true);
          return;
        }
        setError(result.error ?? t('post.actionFailed'));
        lock.current = false;
      } catch {
        if (mounted.current && !retired.current) setUnconfirmed(true);
      } finally {
        if (mounted.current && !retired.current) setBusy(false);
      }
    })();
  }
  return {
    run,
    busy,
    unconfirmed,
    error,
    ownerMatches,
    frozen: busy || unconfirmed || !ownerMatches,
  };
}
