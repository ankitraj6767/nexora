'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import type { CommentView, CommentGifConfig } from '@/lib/types';
import { absoluteTime, compactCount, relativeTime } from '@/lib/format';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { Dialog } from '../../_ui/Dialog';
import { Avatar } from '../Avatar';
import { deleteComment, reactToComment } from '@/app/(public)/p/[postId]/comment-actions';
import { reelComments } from './reel-comment-actions';
import { useCommentSubmission } from '@/app/(public)/p/[postId]/useCommentSubmission';
import { CommentGif, CommentGifAttachment } from '@/app/(public)/p/[postId]/CommentGif';
import {
  useCommentReaction,
  useCommentRowOperation,
} from '@/app/(public)/p/[postId]/useCommentRowOperation';
import { confirmedCommentReaction } from '@/lib/comment-receipt';
import {
  CommentEditControl,
  useCommentEditProjection,
} from '@/app/(public)/p/[postId]/CommentEditControl';

type Sort = 'OLDEST' | 'NEWEST' | 'MOST_LIKED' | 'RELEVANT';

const SORTS: { value: Sort; label: MessageKey }[] = [
  { value: 'RELEVANT', label: 'comments.sortRelevant' },
  { value: 'NEWEST', label: 'comments.sortNewest' },
  { value: 'OLDEST', label: 'comments.sortOldest' },
  { value: 'MOST_LIKED', label: 'comments.sortMostLiked' },
];

const MAX_BODY = 2000;

type Thread =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ready';
      comments: CommentView[];
      nextCursor?: string;
      loadingMore: boolean;
      moreError?: string;
    };

/**
 * The comments panel inside the reels player.
 *
 * A reel's comments are its companion post's (`ShortVideoView.postId`), read through the same endpoint, sort and
 * cursor as the post page, and written with the same actions — so a comment made here is the comment on the post,
 * with the same holds, blocks and muted-word collapsing applied by the server. The panel is a modal dialog, so
 * focus moves into it, Escape closes it, and focus returns to the Comments button.
 *
 * What the post page does and this does not: pinning, moderation and revealing a muted comment. Those stay on the
 * post itself, which "Open post" leads to — the panel is for reading and replying without leaving the video.
 */
export function ReelComments({
  postId,
  viewerId,
  editWindowSeconds,
  gifConfig,
  open,
  onClose,
}: {
  postId: string;
  viewerId?: string;
  editWindowSeconds?: number;
  gifConfig?: CommentGifConfig | null;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const [sort, setSort] = useState<Sort>('RELEVANT');
  const [thread, setThread] = useState<Thread>({ status: 'loading' });
  const [canComment, setCanComment] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; handle: string } | null>(null);
  const seq = useRef(0);
  // Dialog unmounts children when closed; the exact draft/uncertain receipt must live here instead.
  const submission = useCommentSubmission({
    postId,
    viewerId,
    parentCommentId: replyTo?.id,
    gifAllowed: Boolean(gifConfig),
    onConfirmed: (comment, submittedParent) => {
      setReplyTo((current) => (current?.id === submittedParent ? null : current));
      added(comment);
    },
  });

  const loadFirst = useCallback(
    async (order: Sort) => {
      const mine = ++seq.current;
      setThread({ status: 'loading' });
      // A Server Action can reject before it returns its structured result.
      const result = await reelComments(postId, order, null).catch(() => null);
      if (mine !== seq.current) {
        return;
      }
      if (!result?.ok || !result.page) {
        setThread({ status: 'error', message: result?.error ?? t('reels.commentsLoadError') });
        return;
      }
      setCanComment(Boolean(result.page.canComment));
      setThread({
        status: 'ready',
        comments: result.page.comments,
        nextCursor: result.page.nextCursor,
        loadingMore: false,
      });
    },
    [postId, t],
  );

  useEffect(() => {
    if (!open) return undefined;
    void loadFirst(sort);
    return () => {
      seq.current += 1;
    };
  }, [open, sort, loadFirst]);

  async function loadMore() {
    if (thread.status !== 'ready' || !thread.nextCursor || thread.loadingMore) {
      return;
    }
    const cursor = thread.nextCursor;
    const mine = seq.current;
    setThread({ ...thread, loadingMore: true, moreError: undefined });
    const result = await reelComments(postId, sort, cursor).catch(() => null);
    if (mine !== seq.current) {
      return;
    }
    setThread((current) => {
      if (current.status !== 'ready') {
        return current;
      }
      if (!result?.ok || !result.page) {
        return {
          ...current,
          loadingMore: false,
          moreError: result?.error ?? t('reels.commentsLoadError'),
        };
      }
      const seen = new Set(current.comments.map((comment) => comment.id));
      return {
        status: 'ready',
        comments: [
          ...current.comments,
          ...result.page.comments.filter((comment) => !seen.has(comment.id)),
        ],
        nextCursor: result.page.nextCursor,
        loadingMore: false,
      };
    });
  }

  /** Puts the created comment where it belongs without refetching: a root on top, a reply under its root. */
  function added(comment: CommentView) {
    setThread((current) => {
      if (current.status !== 'ready') {
        return current;
      }
      if (containsComment(current.comments, comment.id)) return current;
      const parentId = comment.parentCommentId;
      if (!parentId) {
        return { ...current, comments: [comment, ...current.comments] };
      }
      return {
        ...current,
        comments: current.comments.map((root) => insertReply(root, parentId, comment)),
      };
    });
  }

  function removed(commentId: string) {
    setThread((current) =>
      current.status === 'ready'
        ? { ...current, comments: removeComment(current.comments, commentId) }
        : current,
    );
  }

  return (
    <Dialog open={open} onClose={onClose} title={t('reels.commentsTitle')} size="md">
      <div className="space-y-12">
        <div
          role="group"
          aria-label={t('comments.sortLabel')}
          className="flex flex-wrap items-center gap-4"
        >
          {SORTS.map((candidate) => {
            const active = candidate.value === sort;
            return (
              <button
                key={candidate.value}
                type="button"
                onClick={() => setSort(candidate.value)}
                aria-pressed={active}
                className={`nx-focusable min-h-tap rounded-full px-12 text-xs ${
                  active
                    ? 'bg-accent-subtle font-semibold text-accent-text'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                {t(candidate.label)}
              </button>
            );
          })}
        </div>

        {thread.status === 'loading' ? (
          <div className="space-y-8" aria-busy="true">
            <span className="sr-only">{t('reels.commentsLoading')}</span>
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex gap-8">
                <div className="nx-skeleton h-32 w-32 rounded-full" />
                <div className="flex-1 space-y-4">
                  <div className="nx-skeleton h-12 w-1/3" />
                  <div className="nx-skeleton h-12 w-full" />
                </div>
              </div>
            ))}
          </div>
        ) : thread.status === 'error' ? (
          <div role="alert" className="space-y-8">
            <p className="text-sm text-text">{thread.message}</p>
            <button type="button" className="nx-btn-secondary" onClick={() => void loadFirst(sort)}>
              {t('common.retry')}
            </button>
          </div>
        ) : (
          <>
            {thread.comments.length === 0 ? (
              <p className="py-16 text-center text-sm text-text-muted">
                {t('comments.empty')}
                {canComment ? ` ${t('comments.beFirst')}` : ''}
              </p>
            ) : (
              <ul className="max-h-[50vh] space-y-4 overflow-y-auto">
                {thread.comments.map((comment) => (
                  <li key={comment.id}>
                    <ReelComment
                      postId={postId}
                      viewerId={viewerId}
                      editWindowSeconds={editWindowSeconds}
                      comment={comment}
                      canComment={canComment && !submission.frozen}
                      onReply={(target) => {
                        if (!submission.frozen) setReplyTo(target);
                      }}
                      onRemoved={removed}
                    />
                  </li>
                ))}
              </ul>
            )}

            {thread.nextCursor ? (
              <div className="flex flex-col items-center gap-4">
                <button
                  type="button"
                  className="nx-btn-ghost"
                  disabled={thread.loadingMore}
                  onClick={() => void loadMore()}
                >
                  <span aria-live="polite">
                    {thread.loadingMore ? t('common.loading') : t('common.more')}
                  </span>
                </button>
                {thread.moreError ? (
                  <p role="alert" className="text-xs text-danger">
                    {thread.moreError}
                  </p>
                ) : null}
              </div>
            ) : null}

            {canComment && submission.ownerMatches ? (
              <ReelCommentComposer
                postId={postId}
                viewerId={viewerId}
                gifConfig={gifConfig}
                replyTo={replyTo}
                submission={submission}
                onCancelReply={() => setReplyTo(null)}
              />
            ) : (
              <p className="rounded-md bg-surface-sunken p-12 text-sm text-text-muted">
                {t('comments.closed')}
              </p>
            )}
          </>
        )}

        <div className="flex items-center justify-between border-t border-border pt-12">
          <Link
            href={`/p/${postId}`}
            className="nx-focusable rounded-sm text-sm text-accent-text underline"
          >
            {t('reels.openPost')}
          </Link>
          <button type="button" className="nx-btn-ghost" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function ReelCommentComposer({
  postId,
  viewerId,
  gifConfig,
  replyTo,
  onCancelReply,
  submission,
}: {
  postId: string;
  viewerId?: string;
  gifConfig?: CommentGifConfig | null;
  replyTo: { id: string; handle: string } | null;
  onCancelReply: () => void;
  submission: ReturnType<typeof useCommentSubmission>;
}) {
  const t = useT();
  const fieldId = useId();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const { text, error, held, length, pending, unconfirmed, frozen } = submission;
  const over = length > MAX_BODY;

  useEffect(() => {
    if (replyTo) {
      // The viewer just pressed Reply: the field they asked for takes focus.
      fieldRef.current?.focus();
    }
  }, [replyTo]);

  return (
    <div className="space-y-8 border-t border-border pt-12">
      {replyTo ? (
        <p className="flex items-center gap-8 text-xs text-text-muted">
          <span>{t('reels.replyingTo', { handle: replyTo.handle })}</span>
          <button
            type="button"
            className="nx-btn-ghost min-h-0 px-8 py-4 text-xs"
            onClick={onCancelReply}
            disabled={frozen}
          >
            {t('common.cancel')}
          </button>
        </p>
      ) : null}
      <label htmlFor={fieldId} className="sr-only">
        {replyTo ? t('comments.writeReply') : t('comments.write')}
      </label>
      <textarea
        ref={fieldRef}
        id={fieldId}
        value={text}
        onChange={(event) => submission.change(event.target.value)}
        readOnly={frozen}
        placeholder={replyTo ? t('comments.replyPlaceholder') : t('comments.placeholder')}
        rows={2}
        className="nx-input resize-y"
      />
      <CommentGifAttachment
        postId={postId}
        viewerId={viewerId}
        submission={submission}
        capabilities={gifConfig}
      />
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {unconfirmed ? (
        <div className="space-y-4">
          <p role="alert" className="text-sm text-danger">
            {t('comments.writeUnconfirmed')}
          </p>
          <a
            href={`/p/${postId}#comments-heading`}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable text-sm underline"
          >
            {t('comments.reviewThread')}
          </a>
        </div>
      ) : null}
      {held ? (
        <p aria-live="polite" className="text-sm text-text-muted">
          {t('comments.heldNotice')}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-8">
        {length >= MAX_BODY * 0.8 ? (
          <span
            aria-live="polite"
            className={`text-xs ${over ? 'text-danger' : 'text-text-muted'}`}
          >
            {MAX_BODY - length}
          </span>
        ) : null}
        <button
          type="button"
          onClick={submission.submit}
          disabled={!submission.canSubmit}
          className="nx-btn-primary px-20"
        >
          <span aria-live="polite">
            {pending ? t('composer.posting') : replyTo ? t('comments.reply') : t('comments.submit')}
          </span>
        </button>
      </div>
    </div>
  );
}

function ReelComment({
  postId,
  viewerId,
  editWindowSeconds,
  comment: sourceComment,
  canComment,
  onReply,
  onRemoved,
}: {
  postId: string;
  viewerId?: string;
  editWindowSeconds?: number;
  comment: CommentView;
  canComment: boolean;
  onReply: (target: { id: string; handle: string }) => void;
  onRemoved: (commentId: string) => void;
}) {
  const t = useT();
  const { comment, accept: acceptEdit } = useCommentEditProjection(sourceComment, viewerId);
  const [editOpen, setEditOpen] = useState(false);
  const operation = useCommentRowOperation(postId, comment.id, viewerId);
  const { reaction, accept } = useCommentReaction(comment);
  const liked = Boolean(reaction.own);
  const isPending = operation.frozen || editOpen;
  const error = operation.error;
  if (viewerId && !operation.ownerMatches) return null;
  function toggleLike() {
    if (!viewerId) return;
    const next = liked ? undefined : 'LIKE';
    operation.run(
      async () => {
        const result = await reactToComment(postId, comment.id, next, viewerId);
        return result.ok && !confirmedCommentReaction(result.state, next)
          ? { ok: false, code: 'COMMENT_WRITE_UNCONFIRMED' }
          : result;
      },
      (result) => {
        if ('state' in result && result.state) accept(result.state);
      },
    );
  }
  function remove() {
    if (!viewerId) return;
    operation.run(
      () => deleteComment(postId, comment.id, viewerId),
      () => onRemoved(comment.id),
    );
  }

  return (
    <div className={comment.depth > 0 ? 'ms-24 border-s border-border ps-12' : ''}>
      {comment.body === null ? (
        // Collapsed by the viewer's own muted words; the server did not send them. Revealing is on the post page.
        <p className="py-8 text-xs text-text-muted">{t('comments.collapsedMuted')}</p>
      ) : (
        <article className="py-8">
          <div className="flex items-start gap-8">
            <Avatar displayName={comment.authorDisplayName} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-6 text-xs">
                <Link
                  href={`/u/${comment.authorHandle}`}
                  className="nx-focusable rounded-sm text-sm font-semibold text-text hover:underline"
                >
                  {comment.authorDisplayName}
                </Link>
                <time
                  dateTime={comment.createdAt}
                  title={absoluteTime(comment.createdAt)}
                  className="text-text-muted"
                >
                  {relativeTime(comment.createdAt)}
                </time>
                {comment.editedAt ? (
                  <span
                    className="text-text-muted"
                    title={t('post.editedAt', { time: absoluteTime(comment.editedAt) })}
                  >
                    · {t('post.edited')}
                  </span>
                ) : null}
                {comment.pinned ? (
                  <span className="rounded-full bg-accent-subtle px-6 text-2xs font-medium text-accent-text">
                    {t('comments.pinned')}
                  </span>
                ) : null}
              </p>
              {comment.pendingReview ? (
                <p className="mt-4 text-2xs text-warning">{t('comments.pendingOwn')}</p>
              ) : null}
              <p className="mt-4 whitespace-pre-wrap text-sm text-text">{comment.body}</p>
              {!comment.collapsed ? (
                <CommentGif
                  key={comment.gif?.id ?? comment.id}
                  media={comment.gif}
                  unavailable={comment.gifUnavailable}
                />
              ) : null}
              {operation.unconfirmed ? (
                <div className="mt-4 space-y-4">
                  <p role="alert" className="text-xs text-danger">
                    {t('comments.actionUnconfirmed')}
                  </p>
                  <a
                    href={`/p/${postId}#comments-heading`}
                    target="_blank"
                    rel="noreferrer"
                    className="nx-focusable text-xs underline"
                  >
                    {t('comments.reviewThread')}
                  </a>
                </div>
              ) : null}
              {error ? (
                <p role="alert" className="mt-4 text-xs text-danger">
                  {error}
                </p>
              ) : null}
              {operation.ownerMatches ? (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleLike}
                    disabled={isPending}
                    aria-pressed={liked}
                    aria-label={liked ? t('post.removeReaction') : t('comments.like')}
                    className={`nx-btn-ghost min-h-0 px-8 py-4 text-xs ${liked ? 'text-accent' : ''}`}
                  >
                    <span aria-hidden="true">{liked ? '♥' : '♡'}</span>
                    {reaction.count > 0 ? <span>{compactCount(reaction.count)}</span> : null}
                  </button>
                  {canComment && comment.canReply ? (
                    <button
                      type="button"
                      onClick={() => onReply({ id: comment.id, handle: comment.authorHandle })}
                      disabled={isPending}
                      className="nx-btn-ghost min-h-0 px-8 py-4 text-xs"
                    >
                      {t('comments.reply')}
                    </button>
                  ) : null}
                  {viewerId && comment.isOwn && comment.authorId === viewerId ? (
                    <CommentEditControl
                      comment={comment}
                      viewerId={viewerId}
                      windowSeconds={editWindowSeconds}
                      disabled={operation.frozen}
                      onSaved={acceptEdit}
                      onEditingChange={setEditOpen}
                    />
                  ) : null}
                  {comment.isOwn ? (
                    <button
                      type="button"
                      onClick={remove}
                      disabled={isPending}
                      className="nx-btn-ghost min-h-0 px-8 py-4 text-xs text-danger hover:text-danger"
                    >
                      {t('comments.delete')}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </article>
      )}
      {comment.replies && comment.replies.length > 0 ? (
        <ul>
          {comment.replies.map((reply) => (
            <li key={reply.id}>
              <ReelComment
                postId={postId}
                viewerId={viewerId}
                editWindowSeconds={editWindowSeconds}
                comment={reply}
                canComment={canComment}
                onReply={onReply}
                onRemoved={onRemoved}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function containsComment(comments: CommentView[], id: string): boolean {
  return comments.some(
    (comment) => comment.id === id || containsComment(comment.replies ?? [], id),
  );
}

function insertReply(node: CommentView, parentId: string, reply: CommentView): CommentView {
  if (node.id === parentId) {
    return { ...node, replies: [...(node.replies ?? []), reply] };
  }
  if (!node.replies || node.replies.length === 0) {
    return node;
  }
  return { ...node, replies: node.replies.map((child) => insertReply(child, parentId, reply)) };
}

function removeComment(comments: CommentView[], id: string): CommentView[] {
  return comments
    .filter((comment) => comment.id !== id)
    .map((comment) =>
      comment.replies && comment.replies.length > 0
        ? { ...comment, replies: removeComment(comment.replies, id) }
        : comment,
    );
}
