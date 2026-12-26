'use client';

import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { confirmedCommentCreate, exactCommentGif } from '@/lib/comment-receipt';
import type { CommentView, MediaView } from '@/lib/types';
import { createComment } from './comment-actions';
import {
  startCommentGif,
  finishCommentGif,
  importCommentGif,
  readCommentGif,
} from './comment-gif-actions';

/** Operation-local state shared by the post and reel composer. No optimistic comment, replay, text
 * loss, or unrelated Flight transition can turn an uncertain write into a second comment.
 */
export function useCommentSubmission({
  postId,
  viewerId,
  parentCommentId,
  gifAllowed = false,
  onConfirmed,
}: {
  postId: string;
  viewerId?: string;
  parentCommentId?: string;
  gifAllowed?: boolean;
  onConfirmed: (comment: CommentView, submittedParent?: string) => void;
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [gif, setGif] = useState<MediaView | null>(null);
  const [gifAssetId, setGifAssetId] = useState<string | null>(null);
  const [gifBusy, setGifBusy] = useState(false);
  const [gifError, setGifError] = useState(false);
  const gifLock = useRef(false);
  const selectedAsset = useRef<string | null>(null);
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
  const frozen = pending || unconfirmed || gifBusy || !ownerMatches;
  const gifReady = !!gifAssetId && exactCommentGif(gif, gifAssetId);
  const length = Array.from(text).length;

  function change(value: string) {
    if (locked.current || gifLock.current || !ownerMatches) return;
    setText(value);
    setHeld(false);
  }
  function discard() {
    if (locked.current || gifLock.current || !ownerMatches) return;
    setText('');
    removeGif();
    setError(null);
    setHeld(false);
  }
  function retainAsset(assetId: string) {
    selectedAsset.current = assetId;
    setGifAssetId(assetId);
  }
  function removeGif() {
    if (locked.current || gifLock.current || !ownerMatches) return;
    selectedAsset.current = null;
    setGifAssetId(null);
    setGif(null);
    setGifError(false);
  }
  function acquireGif(file?: File, providerId?: string) {
    if (
      !viewerId ||
      !gifAllowed ||
      !ownerMatches ||
      locked.current ||
      gifLock.current ||
      selectedAsset.current ||
      gifError
    )
      return;
    gifLock.current = true;
    setGifBusy(true);
    setGifError(false);
    void (async () => {
      try {
        let media: MediaView | null = null;
        if (file) {
          if (file.type !== 'image/gif' || file.size <= 0) throw Error('invalid GIF');
          const ticket = await startCommentGif(postId, viewerId, file.size);
          if (!mounted.current || retired.current) return;
          if (!ticket) throw Error('unconfirmed ticket');
          retainAsset(ticket.assetId);
          const response = await fetch(ticket.url, {
            method: 'PUT',
            headers: ticket.headers,
            body: file,
          });
          if (!mounted.current || retired.current) return;
          if (!response.ok) throw Error('unconfirmed upload');
          media = await finishCommentGif(postId, viewerId, ticket.assetId);
        } else if (providerId) {
          media = await importCommentGif(postId, viewerId, providerId);
        }
        if (!mounted.current || retired.current) return;
        if (!media) throw Error('unconfirmed media');
        retainAsset(media.id);
        setGif(media);
      } catch {
        if (mounted.current && !retired.current) setGifError(true);
      } finally {
        gifLock.current = false;
        if (mounted.current && !retired.current) setGifBusy(false);
      }
    })();
  }
  function checkGif() {
    const assetId = selectedAsset.current;
    if (!viewerId || !ownerMatches || locked.current || gifLock.current || !assetId) return;
    gifLock.current = true;
    setGifBusy(true);
    void (async () => {
      try {
        const media = await readCommentGif(postId, viewerId, assetId);
        if (!mounted.current || retired.current || selectedAsset.current !== assetId) return;
        if (!media) {
          setGifError(true);
          return;
        }
        setGif(media);
        setGifError(false);
      } catch {
        if (mounted.current && !retired.current) setGifError(true);
      } finally {
        gifLock.current = false;
        if (mounted.current && !retired.current) setGifBusy(false);
      }
    })();
  }
  function submit() {
    if (
      !viewerId ||
      locked.current ||
      gifLock.current ||
      frozen ||
      gifError ||
      length > 2000 ||
      (gifAssetId ? !gifReady || !gifAllowed : text.trim() === '') ||
      selectedAsset.current !== gifAssetId
    )
      return;
    const scope = {
      postId,
      viewerId,
      parentCommentId,
      body: text,
      gifMediaId: gifAssetId ?? undefined,
    };
    locked.current = true;
    setPending(true);
    setError(null);
    setHeld(false);
    void (async () => {
      try {
        const result = scope.gifMediaId
          ? await createComment(
              postId,
              scope.body,
              scope.parentCommentId,
              viewerId,
              scope.gifMediaId,
            )
          : await createComment(postId, scope.body, scope.parentCommentId, viewerId);
        if (!mounted.current || retired.current) return;
        if (result.ok && confirmedCommentCreate(result.comment, scope)) {
          selectedAsset.current = null;
          setGifAssetId(null);
          setGif(null);
          setGifError(false);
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
        if (
          scope.gifMediaId &&
          ['COMMENT_GIF_UNAVAILABLE', 'MEDIA_NOT_FOUND'].includes(result.code ?? '')
        ) {
          setGif(null);
          setGifError(true);
        }
        setError(
          result.code === 'COMMENT_GIF_UNAVAILABLE'
            ? t('comments.gifUnavailable')
            : (result.error ?? t('comments.postFailed')),
        );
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
    gif,
    gifAssetId,
    gifBusy,
    gifError,
    gifReady,
    acquireGif,
    checkGif,
    removeGif,
    canSubmit:
      !frozen &&
      !gifError &&
      length <= 2000 &&
      (gifAssetId ? gifReady && gifAllowed : text.trim() !== ''),
  };
}
