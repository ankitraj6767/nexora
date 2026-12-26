'use client';

import { useState, useRef } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useCommentRowOperation } from './useCommentRowOperation';
import Link from 'next/link';
import type { CommentView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { Avatar } from '@/app/(app)/Avatar';
import { useLocale } from '@/i18n/client';
import { approveComment, hideComment } from './comment-actions';
import { CommentGif } from './CommentGif';

/**
 * The post author's approval queue — `GET /posts/{id}/comments/held`.
 *
 * <h2>Everything held lands here, whatever held it</h2>
 * A comment can be held by the author's own controls (hold-for-review, filtered words), because the author has
 * restricted the commenter, or because the author's interaction limits cover the commenter. The server does not
 * say which, and this list does not guess: to the author they are all "waiting for you". The last two are silent
 * holds — the commenter sees their comment as published — so nothing here may be surfaced to them, and approving
 * simply makes it public for everybody.
 *
 * Rendered only for the post's author; anybody else is refused by the server and never gets this component.
 */
export function HeldComments({
  postId,
  comments,
  viewerId,
}: {
  postId: string;
  comments: CommentView[];
  viewerId: string;
}) {
  const { t, formatLocale } = useLocale();

  const activeViewer = useReactionViewer();
  const retired = useRef(false);
  if (activeViewer !== viewerId) retired.current = true;
  if (retired.current || comments.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="held-comments-heading" className="nx-card space-y-8 p-16">
      <h2 id="held-comments-heading" className="text-base">
        {t('comments.held.title', { count: comments.length })}
      </h2>
      <p className="text-xs text-text-muted">{t('comments.held.lead')}</p>
      <ul className="divide-y divide-border">
        {comments.map((comment) => (
          <li key={comment.id}>
            <HeldComment
              postId={postId}
              viewerId={viewerId}
              comment={comment}
              formatLocale={formatLocale}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function HeldComment({
  postId,
  viewerId,
  comment,
  formatLocale,
}: {
  postId: string;
  viewerId: string;
  comment: CommentView;
  formatLocale: string;
}) {
  const { t } = useLocale();
  const [outcome, setOutcome] = useState<'approved' | 'hidden' | null>(null);
  const operation = useCommentRowOperation(postId, comment.id, viewerId);
  const { error, frozen, unconfirmed } = operation;
  if (!operation.ownerMatches) return null;

  if (outcome) {
    return (
      <p aria-live="polite" className="py-8 text-sm text-text-muted">
        {outcome === 'approved' ? t('comments.held.approved') : t('comments.held.hidden')}
      </p>
    );
  }

  return (
    <article className="flex items-start gap-8 py-12">
      <Link
        href={`/u/${comment.authorHandle}`}
        className="nx-focusable rounded-full"
        tabIndex={-1}
        aria-hidden="true"
      >
        <Avatar displayName={comment.authorDisplayName} size="sm" />
      </Link>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-6 text-xs">
          <Link
            href={`/u/${comment.authorHandle}`}
            className="nx-focusable rounded-sm text-sm font-semibold text-text hover:underline"
          >
            {comment.authorDisplayName}
          </Link>
          <span className="text-text-muted">@{comment.authorHandle}</span>
          <span aria-hidden="true" className="text-text-muted">
            ·
          </span>
          <time
            dateTime={comment.createdAt}
            title={absoluteTime(comment.createdAt, formatLocale)}
            className="text-text-muted"
          >
            {relativeTime(comment.createdAt, formatLocale)}
          </time>
        </p>
        <p className="mt-4 whitespace-pre-wrap text-base text-text">{comment.body ?? ''}</p>

        {comment.body !== null && !comment.collapsed ? (
          <CommentGif
            key={comment.gif?.id ?? comment.id}
            media={comment.gif}
            unavailable={comment.gifUnavailable}
          />
        ) : null}
        {unconfirmed ? (
          <div className="mt-8 space-y-4">
            <p role="alert" className="text-xs text-danger">
              {t('comments.actionUnconfirmed')}
            </p>
            <a
              href={`/p/${postId}#held-comments-heading`}
              target="_blank"
              rel="noreferrer"
              className="nx-focusable text-xs underline"
            >
              {t('comments.reviewThread')}
            </a>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-8 text-xs text-danger">
            {error}
          </p>
        ) : null}

        <div className="mt-8 flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() =>
              operation.run(
                () => approveComment(postId, comment.id, viewerId),
                () => setOutcome('approved'),
              )
            }
            disabled={frozen}
            className="nx-btn-secondary px-12 text-xs"
          >
            {t('comments.approve')}
          </button>
          <button
            type="button"
            onClick={() =>
              operation.run(
                () => hideComment(postId, comment.id, viewerId),
                () => setOutcome('hidden'),
              )
            }
            disabled={frozen}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('comments.held.keepHidden')}
          </button>
        </div>
      </div>
    </article>
  );
}
