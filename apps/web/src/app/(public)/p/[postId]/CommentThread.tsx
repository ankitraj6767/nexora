'use client';

import { useOptimistic, useState, useTransition } from 'react';
import Link from 'next/link';
import type { CommentView } from '@/lib/types';
import { absoluteTime, compactCount, relativeTime } from '@/lib/format';
import { Avatar } from '@/app/(app)/Avatar';
import { useLocale } from '@/i18n/client';
import {
  approveComment,
  createComment,
  deleteComment,
  hideComment,
  reactToComment,
} from './comment-actions';

/**
 * The comment thread on a post.
 *
 * <h2>Nesting is bounded by the server, and the UI follows it rather than deciding</h2>
 * `CommentView.canReply` is false at maximum depth even when the viewer could otherwise comment, so the
 * reply affordance is driven entirely by that flag. Choosing a depth limit here as well would give two
 * sources of truth, and the client's would be the one that was wrong.
 *
 * Indentation stops before the nesting does. Past the second level the visual indent is dropped and the
 * parent is named instead — at phone widths a fourth-level indent leaves about twelve characters of
 * usable line.
 *
 * <h2>Oldest first</h2>
 * Unlike every other list in the product. A reply that appeared above the comment it answers is
 * incoherent, so the server orders the thread ascending and this renders it in the order given.
 */

const MAX_BODY = 2000;
/** Indent levels that get a visual offset. Deeper replies are labelled instead. */
const MAX_VISUAL_DEPTH = 2;

export function CommentThread({
  postId,
  comments,
  canComment,
  /** Copy for why commenting is closed, straight from the server's refusal. */
  closedReason,
  /**
   * False for an anonymous reader. Every per-comment control (react, reply, delete, moderate) needs an
   * account, so they are absent rather than present and failing with a 401 — brief §69's no-fake-buttons rule.
   */
  interactive = true,
}: {
  postId: string;
  comments: CommentView[];
  canComment: boolean;
  closedReason?: React.ReactNode;
  interactive?: boolean;
}) {
  const { t } = useLocale();
  const total = countComments(comments);

  return (
    <section aria-labelledby="comments-heading" className="space-y-16">
      <h2 id="comments-heading" className="text-lg">
        {total === 0 ? t('comments.heading') : t('post.commentCount', { count: total })}
      </h2>

      {canComment ? (
        <CommentComposer postId={postId} />
      ) : (
        // Stated rather than a disabled box. A greyed-out textarea does not explain itself, and the
        // server already wrote the reason.
        <p className="nx-card p-16 text-sm text-text-muted">
          {closedReason ?? t('comments.closed')}
        </p>
      )}

      {comments.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t('comments.empty')}
          {canComment ? ' Be the first.' : ''}
        </p>
      ) : (
        <ul className="space-y-4">
          {comments.map((comment) => (
            <li key={comment.id}>
              <CommentItem postId={postId} comment={comment} interactive={interactive} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Counts a thread including replies, so the heading matches what is on screen. */
function countComments(comments: CommentView[]): number {
  return comments.reduce((sum, comment) => sum + 1 + countComments(comment.replies ?? []), 0);
}

function CommentComposer({
  postId,
  parentCommentId,
  onDone,
  autoFocus = false,
}: {
  postId: string;
  parentCommentId?: string;
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const { t } = useLocale();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [isPending, startTransition] = useTransition();

  const length = Array.from(text).length;
  const over = length > MAX_BODY;

  function submit() {
    setError(null);
    setHeld(false);
    startTransition(async () => {
      const result = await createComment(postId, text, parentCommentId);
      if (!result.ok) {
        // The text is deliberately not cleared. Brief §45: do not silently lose user-created content.
        setError(result.error ?? 'We could not post that comment.');
        return;
      }
      setText('');
      if (result.comment?.pendingReview) {
        // Labelled, not hidden. The comment exists and its author can see it; saying so is what
        // separates this from shadow banning.
        setHeld(true);
      } else {
        onDone?.();
      }
    });
  }

  return (
    <div className={parentCommentId ? 'mt-8' : 'nx-card p-16'}>
      <label htmlFor={`comment-${parentCommentId ?? 'root'}`} className="sr-only">
        {parentCommentId ? 'Write a reply' : t('comments.write')}
      </label>
      <textarea
        id={`comment-${parentCommentId ?? 'root'}`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={parentCommentId ? 'Write a reply…' : 'Write a comment…'}
        rows={parentCommentId ? 2 : 3}
        // No maxLength: it truncates a paste silently, which loses text without saying so.
        className="nx-input resize-y"
        /* eslint-disable-next-line jsx-a11y/no-autofocus -- Only auto-focused when this composer mounts
           in response to the user pressing Reply (see the call site), never on page load; the rule cannot
           tell those apart. Focusing the field a user just asked for is what WAI-ARIA recommends — the
           objection to autoFocus is focus moving before a screen reader has announced the page, which
           cannot happen here because the page is already announced. Block comment rather than `//`
           because a line directive applies to the next *line*, which would be another comment. */
        autoFocus={autoFocus}
      />

      {error ? (
        <p role="alert" className="mt-8 text-sm text-danger">
          {error}
        </p>
      ) : null}

      {held ? (
        <p aria-live="polite" className="mt-8 text-sm text-text-muted">
          Posted, and waiting for the author to approve it. You can see it; other people cannot yet.
        </p>
      ) : null}

      <div className="mt-8 flex items-center justify-end gap-8">
        {length >= MAX_BODY * 0.8 ? (
          <span
            aria-live="polite"
            className={`text-xs ${over ? 'text-danger' : 'text-text-muted'}`}
          >
            {MAX_BODY - length}
          </span>
        ) : null}

        {parentCommentId && onDone ? (
          <button type="button" onClick={onDone} className="nx-btn-ghost px-12 text-xs">
            {t('common.cancel')}
          </button>
        ) : null}

        <button
          type="button"
          onClick={submit}
          disabled={isPending || text.trim() === '' || over}
          className="nx-btn-primary px-20"
        >
          <span aria-live="polite">
            {isPending ? t('composer.posting') : parentCommentId ? t('comments.reply') : 'Comment'}
          </span>
        </button>
      </div>
    </div>
  );
}

function CommentItem({
  postId,
  comment,
  interactive,
}: {
  postId: string;
  comment: CommentView;
  interactive: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [replying, setReplying] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [hidden, setHidden] = useState(false);

  const [optimistic, applyOptimistic] = useOptimistic(
    { count: comment.reactionCount, own: comment.viewerReaction },
    (state, next: string | undefined) => {
      const had = Boolean(state.own);
      const has = Boolean(next);
      // Switching type leaves the total alone; only adding or removing moves it. Mirrors the server,
      // so the optimistic number matches the one that replaces it.
      return { count: state.count + (has ? 1 : 0) - (had ? 1 : 0), own: next };
    },
  );

  const liked = Boolean(optimistic.own);
  const indent = Math.min(comment.depth, MAX_VISUAL_DEPTH);

  if (removed) {
    return (
      <p aria-live="polite" className="py-8 text-sm text-text-muted">
        Comment deleted.
      </p>
    );
  }

  function toggleReaction() {
    setError(null);
    startTransition(async () => {
      const next = liked ? undefined : 'LIKE';
      applyOptimistic(next);
      const result = await reactToComment(postId, comment.id, next);
      if (!result.ok) {
        // useOptimistic discards the optimistic value when the transition ends, so there is no manual
        // rollback. Surfacing the reason is the part that needs doing.
        setError(result.error ?? 'That did not register.');
      }
    });
  }

  function run(action: () => Promise<{ ok: boolean; error?: string }>, onOk: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        onOk();
      } else {
        setError(result.error ?? 'That did not work.');
      }
    });
  }

  return (
    // A logical margin, so a reply indents from the reading edge — the right, in a right-to-left layout.
    <div style={{ marginInlineStart: `${indent * 24}px` }}>
      <article className={`py-12 ${comment.depth > 0 ? 'border-s border-border ps-12' : ''}`}>
        <header className="flex items-start gap-8">
          <Link href={`/u/${comment.authorHandle}`} className="nx-focusable rounded-full">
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
                title={absoluteTime(comment.createdAt)}
                className="text-text-muted"
              >
                {relativeTime(comment.createdAt)}
              </time>
              {comment.editedAt ? (
                <span
                  className="text-text-muted"
                  title={`Edited ${absoluteTime(comment.editedAt)}`}
                >
                  · edited
                </span>
              ) : null}
              {comment.pinned ? (
                <span className="rounded-full bg-accent-subtle px-6 text-2xs font-medium text-accent-text">
                  Pinned
                </span>
              ) : null}
            </p>

            {/*
              `pendingReview` can only be true for the viewer's own comment — a held comment belonging
              to somebody else is not returned at all. So this label always means "yours, waiting", and
              showing it is what makes the hold honest rather than a shadow ban.
            */}
            {comment.pendingReview ? (
              <p className="mt-4 text-2xs text-warning">
                Waiting for the author to approve. Only you can see this.
              </p>
            ) : null}

            {hidden ? (
              <p className="mt-4 text-2xs text-text-muted">
                Hidden on your post. They have not been told, and they still see their own comment.
              </p>
            ) : null}

            <p className="mt-4 whitespace-pre-wrap text-base text-text">{comment.body}</p>

            {error ? (
              <p role="alert" className="mt-8 text-xs text-danger">
                {error}
              </p>
            ) : null}

            {interactive ? (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={toggleReaction}
                  disabled={isPending}
                  aria-pressed={liked}
                  aria-label={liked ? 'Remove your reaction' : 'Like this comment'}
                  className={`nx-btn-ghost min-h-0 px-8 py-4 text-xs ${liked ? 'text-accent' : ''}`}
                >
                  <span aria-hidden="true">{liked ? '♥' : '♡'}</span>
                  {optimistic.count > 0 ? <span>{compactCount(optimistic.count)}</span> : null}
                </button>

                {comment.canReply ? (
                  <button
                    type="button"
                    onClick={() => setReplying(!replying)}
                    className="nx-btn-ghost min-h-0 px-8 py-4 text-xs"
                    aria-expanded={replying}
                  >
                    Reply
                  </button>
                ) : null}

                {comment.isOwn ? (
                  <button
                    type="button"
                    onClick={() =>
                      run(
                        () => deleteComment(postId, comment.id),
                        () => setRemoved(true),
                      )
                    }
                    disabled={isPending}
                    className="nx-btn-ghost min-h-0 px-8 py-4 text-xs text-danger hover:text-danger"
                  >
                    Delete
                  </button>
                ) : null}

                {/* Post-author controls. `canModerate` is the server's answer, not a guess from ownership. */}
                {comment.canModerate && !comment.isOwn ? (
                  <>
                    {comment.pendingReview ? (
                      <button
                        type="button"
                        onClick={() =>
                          run(
                            () => approveComment(postId, comment.id),
                            () => {},
                          )
                        }
                        disabled={isPending}
                        className="nx-btn-ghost min-h-0 px-8 py-4 text-xs"
                      >
                        Approve
                      </button>
                    ) : null}
                    {!hidden ? (
                      <button
                        type="button"
                        onClick={() =>
                          run(
                            () => hideComment(postId, comment.id),
                            () => setHidden(true),
                          )
                        }
                        disabled={isPending}
                        className="nx-btn-ghost min-h-0 px-8 py-4 text-xs"
                      >
                        Hide
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : optimistic.count > 0 ? (
              <p className="mt-4 text-xs text-text-muted">
                <span aria-hidden="true">♥ </span>
                {compactCount(optimistic.count)}
              </p>
            ) : null}

            {replying ? (
              <CommentComposer
                postId={postId}
                parentCommentId={comment.id}
                onDone={() => setReplying(false)}
                /* eslint-disable-next-line jsx-a11y/no-autofocus -- Reached only when `replying` is true,
                   i.e. the user has just pressed Reply. Focus-on-interaction, not focus-on-load; see the
                   fuller note in CommentComposer. */
                autoFocus
              />
            ) : null}
          </div>
        </header>
      </article>

      {comment.replies && comment.replies.length > 0 ? (
        <ul>
          {comment.replies.map((reply) => (
            <li key={reply.id}>
              <CommentItem postId={postId} comment={reply} interactive={interactive} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
