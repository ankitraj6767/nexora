'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { confirmedCommentCreate } from '@/lib/comment-receipt';
import type { CommentView } from '@/lib/types';
import { createComment } from './comment-actions';

/** Operation-local state shared by the post and reel composer. No optimistic comment, replay, text
 * loss, or unrelated Flight transition can turn an uncertain write into a second comment.
 */
export function useCommentSubmission({
  postId,
  viewerId,
  parentCommentId,
  onConfirmed,
}: {
  postId: string;
  viewerId?: string;
  parentCommentId?: string;
  onConfirmed: (comment: CommentView, submittedParent?: string) => void;
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const locked = useRef(false);
  const mounted = useRef(false);
  const retired = useRef(false);
  const initial = useRef({ postId, viewerId });
  if (
    activeViewer !== viewerId ||
    initial.current.viewerId !== viewerId ||
    initial.current.postId !== postId
  )
    retired.current = true;
  const ownerMatches = !!viewerId && activeViewer === viewerId && !retired.current;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const frozen = pending || unconfirmed || !ownerMatches;
  const length = Array.from(text).length;

  function change(value: string) {
    if (locked.current || !ownerMatches) return;
    setText(value);
    setHeld(false);
  }
  function discard() {
    if (locked.current || !ownerMatches) return;
    setText('');
    setError(null);
    setHeld(false);
  }
  function submit() {
    if (!viewerId || locked.current || frozen || text.trim() === '' || length > 2000) return;
    const scope = { postId, viewerId, parentCommentId, body: text };
    locked.current = true;
    setPending(true);
    setError(null);
    setHeld(false);
    void (async () => {
      try {
        const result = await createComment(postId, scope.body, scope.parentCommentId, viewerId);
        if (!mounted.current || retired.current) return;
        if (result.ok && confirmedCommentCreate(result.comment, scope)) {
          setText('');
          setHeld(result.comment.pendingReview);
          locked.current = false;
          try {
            onConfirmed(result.comment, scope.parentCommentId);
          } catch {
            /* The exact receipt remains confirmed even if a presentation callback fails. */
          }
          return;
        }
        if (
          result.ok ||
          result.code === 'COMMENT_WRITE_UNCONFIRMED' ||
          result.code === 'COMMENT_SCOPE_CHANGED'
        ) {
          setUnconfirmed(true);
          return;
        }
        setError(result.error ?? t('comments.postFailed'));
        locked.current = false;
      } catch {
        if (mounted.current && !retired.current) setUnconfirmed(true);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return {
    text,
    change,
    discard,
    submit,
    error,
    held,
    pending,
    unconfirmed,
    frozen,
    length,
    ownerMatches,
  };
}
