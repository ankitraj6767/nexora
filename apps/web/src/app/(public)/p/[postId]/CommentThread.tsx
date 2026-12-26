'use client';

import type { ReasonOption } from '@/lib/types';
import { ReportDialog } from '@/app/(app)/ReportDialog';

import { useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { CommentView } from '@/lib/types';
import { absoluteTime, compactCount, relativeTime } from '@/lib/format';
import { Avatar } from '@/app/(app)/Avatar';
import { useAnalytics } from '@/app/_analytics/AnalyticsProvider';
import { useLocale } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import {
  approveComment,
  createComment,
  deleteComment,
  hideComment,
  pinComment,
  reactToComment,
  revealMutedComment,
} from './comment-actions';
import { Translatable } from '@/app/_post/Translatable';
import { commentThreadFingerprint } from './comment-thread-fingerprint';
import { readSortedComments } from './comment-sort-actions';

export type CommentSort = 'OLDEST' | 'NEWEST' | 'MOST_LIKED' | 'RELEVANT';

const SORT_LABELS: Record<CommentSort, MessageKey> = {
  OLDEST: 'comments.sortOldest',
  NEWEST: 'comments.sortNewest',
  MOST_LIKED: 'comments.sortMostLiked',
  RELEVANT: 'comments.sortRelevant',
};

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
 * <h2>Order is the server's</h2>
 * `?sort=` orders the top-level comments (oldest first by default, then newest, most liked, relevant), and every
 * order puts the pinned comment first. Replies always stay oldest first under their root — a reply above the
 * comment it answers is incoherent — so this renders exactly the order given. The sort control is a row of
 * links, not a `<select>` that navigates on change: arrowing through a select would reload the page per step.
 *
 * <h2>Pinning</h2>
 * The post author may pin one top-level comment (`PUT /comments/{id}/pin`); pinning another replaces it. The
 * control is offered only where the server would accept it: the author's own post, a published root comment.
 *
 * <h2>Muted words</h2>
 * A comment matching one of the viewer's muted words arrives `collapsed` with a null body, so the words never
 * reach the page unless asked for. It renders as a one-line row with a Show control that refetches the thread
 * with `?showMuted=true` and reveals that one comment only.
 */

const MAX_BODY = 2000;
/** Indent levels that get a visual offset. Deeper replies are labelled instead. */
const MAX_VISUAL_DEPTH = 2;

export function CommentThread({
  postId,
  postLanguage,
  comments,
  reportViewerId,
  reportOptions = [],
  canComment,
  /** Copy for why commenting is closed, straight from the server's refusal. */
  closedReason,
  /**
   * False for an anonymous reader. Every per-comment control (react, reply, delete, moderate) needs an
   * account, so they are absent rather than present and failing with a 401 — brief §69's no-fake-buttons rule.
   */
  interactive = true,
  sort = 'OLDEST',
  sorts = [],
  canPin = false,
  pageSize = 50,
}: {
  postId: string;
  /**
   * The post's language tag. Comments carry none of their own, so "See translation" on a comment is offered by
   * the conversation's language; the provider detects the comment's actual language.
   */
  postLanguage?: string;
  comments: CommentView[];
  reportViewerId?: string;
  reportOptions?: ReasonOption[];
  canComment: boolean;
  closedReason?: React.ReactNode;
  interactive?: boolean;
  /** The order the server was asked for. */
  sort?: CommentSort;
  /** The orders to offer. Empty hides the control. */
  sorts?: readonly CommentSort[];
  /** True when the viewer wrote the post, which is who may pin. */
  canPin?: boolean;
  /** The `limit` this page was read with, so revealing a muted comment re-reads the same page. */
  pageSize?: number;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const pinInFlight = useRef(false);
  const [pinning, setPinning] = useState(false);
  const query = useSearchParams();
  const source = commentThreadFingerprint(postId, sort, interactive, canComment, canPin, comments);
  function canonicalSort(value: string | null): CommentSort {
    return value && Object.hasOwn(SORT_LABELS, value) ? (value as CommentSort) : 'OLDEST';
  }
  function currentRouteSort(): CommentSort {
    return canonicalSort(
      typeof window === 'undefined'
        ? query.get('sort')
        : new URL(window.location.href).searchParams.get('sort'),
    );
  }
  const routeSort = currentRouteSort();
  const [threadSnapshot, setThreadSnapshot] = useState<{
    source: string;
    // The server may catch up to an already selected local sort with the exact pre-pin rows.
    // Only this semantic handoff is compatible, not any arbitrary changed server projection.
    handoffSource?: string;
    postId: string;
    sort: CommentSort;
    thread: CommentView[];
  } | null>(null);
  const [pendingSort, setPendingSort] = useState<{
    postId: string;
    source: string;
    candidate: CommentSort;
  } | null>(null);
  const [sortFailure, setSortFailure] = useState<{ postId: string; source: string } | null>(null);
  const sorting =
    pendingSort?.postId === postId && pendingSort.source === source ? pendingSort.candidate : null;
  const sortError = sortFailure?.postId === postId && sortFailure.source === source;
  const requestId = useRef(0);
  const scope = useRef({ postId, source });
  useEffect(() => {
    scope.current = { postId, source };
    return () => {
      requestId.current += 1;
    };
  }, [postId, source]);
  // A delayed server render may catch up to the locally selected sort using precisely the
  // unpinned/pre-mutation rows that were visible before the confirmed write. That exact
  // handoff is not a new authoritative comment state. Any other viewer-filtered change,
  // permission change, actual acknowledgment, or route change retires the projection.
  const snapshot =
    threadSnapshot &&
    (threadSnapshot.source === source || threadSnapshot.handoffSource === source) &&
    threadSnapshot.postId === postId &&
    threadSnapshot.sort === routeSort
      ? threadSnapshot
      : null;
  if (threadSnapshot && !snapshot) {
    // Retire permanently rather than allowing an old snapshot to reappear if props later
    // return to their previous values (for example a genuine later unpin in another tab).
    setThreadSnapshot(null);
  }
  const activeSort = snapshot?.sort ?? sort;
  const rows = snapshot?.thread ?? comments;
  const total = countComments(rows);

  async function selectSort(
    event: React.MouseEvent<HTMLAnchorElement>,
    candidate: CommentSort,
    href: string,
  ) {
    // Retain a real address for keyboard, open-in-new-tab, copy, and no-JavaScript navigation.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    if (pinInFlight.current) return;
    if (candidate === activeSort && sorting === null) return;
    const id = ++requestId.current;
    const initialPath = window.location.pathname;
    const initialHref = window.location.href;
    setPendingSort({ postId, source, candidate });
    setSortFailure(null);
    const current = () =>
      requestId.current === id &&
      scope.current.postId === postId &&
      scope.current.source === source &&
      window.location.pathname === initialPath;
    try {
      const result = await readSortedComments(postId, candidate, pageSize);
      if (!current() || window.location.href !== initialHref) return;
      if (!result.ok) {
        // An actual denial needs a fresh protected document, not a stale privileged thread.
        if (result.denied) {
          window.location.replace(href);
          return;
        }
        setSortFailure({ postId, source });
        return;
      }
      if (result.sort !== candidate) {
        setSortFailure({ postId, source });
        return;
      }
      // The authorized read succeeded: change selection, rows, and the shareable URL together.
      // This preserves the existing composer/draft and scroll rather than replacing the page's Flight tree.
      window.history.replaceState(null, '', href);
      setThreadSnapshot({ source, postId, sort: candidate, thread: result.thread });
    } catch {
      if (current()) setSortFailure({ postId, source });
    } finally {
      if (current()) setPendingSort(null);
    }
  }

  async function updatePin(commentId: string, pinned: boolean) {
    if (pinInFlight.current || sorting !== null) return { ok: false };
    pinInFlight.current = true;
    setPinning(true);
    const initialPath = window.location.pathname;
    // The active rows can be a confirmed read of a new sort while server props still describe the
    // previous sort. Remember both exact authorized sources before submitting the pin.
    const prePinSource = commentThreadFingerprint(
      postId,
      activeSort,
      interactive,
      canComment,
      canPin,
      rows,
    );
    const compatible = (candidate: string) => candidate === source || candidate === prePinSource;
    try {
      const result = await pinComment(commentId, pinned, activeSort, pageSize);
      if (
        result.ok &&
        scope.current.postId === postId &&
        compatible(scope.current.source) &&
        window.location.pathname === initialPath &&
        currentRouteSort() === activeSort
      ) {
        if (result.thread) {
          setThreadSnapshot({
            source,
            handoffSource: prePinSource,
            postId,
            sort: activeSort,
            thread: result.thread,
          });
        } else {
          router.refresh();
        }
      }
      return result;
    } finally {
      pinInFlight.current = false;
      setPinning(false);
    }
  }

  return (
    <section aria-labelledby="comments-heading" className="space-y-16">
      <div className="flex flex-wrap items-center justify-between gap-8">
        <h2 id="comments-heading" className="text-lg">
          {total === 0 ? t('comments.heading') : t('post.commentCount', { count: total })}
        </h2>
        {sorts.length > 1 && rows.length > 0 ? (
          <nav
            aria-label={t('comments.sortLabel')}
            aria-busy={sorting !== null}
            className="flex flex-wrap items-center gap-4"
          >
            {sorts.map((candidate) => {
              const active = candidate === activeSort;
              const href =
                candidate === 'OLDEST' ? `/p/${postId}` : `/p/${postId}?sort=${candidate}`;
              return (
                <a
                  key={candidate}
                  href={href}
                  onClick={(event) => void selectSort(event, candidate, href)}
                  aria-current={active ? 'true' : undefined}
                  aria-disabled={pinning || undefined}
                  className={`nx-focusable rounded-full px-8 py-2 text-xs ${
                    active
                      ? 'bg-accent-subtle font-semibold text-accent-text'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  {t(SORT_LABELS[candidate])}
                </a>
              );
            })}
          </nav>
        ) : null}
      </div>

      {sortError ? (
        <p role="alert" className="text-sm text-danger">
          {t('common.genericError')}
        </p>
      ) : null}

      {canComment ? (
        <CommentComposer postId={postId} />
      ) : (
        // Stated rather than a disabled box. A greyed-out textarea does not explain itself, and the
        // server already wrote the reason.
        <p className="nx-card p-16 text-sm text-text-muted">
          {closedReason ?? t('comments.closed')}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t('comments.empty')}
          {canComment ? ` ${t('comments.beFirst')}` : ''}
        </p>
      ) : (
        <ul className="space-y-4">
          {rows.map((comment) => (
            <li key={comment.id}>
              <CommentItem
                postId={postId}
                postLanguage={postLanguage}
                comment={comment}
                reportViewerId={reportViewerId}
                reportOptions={reportOptions}
                interactive={interactive}
                canPin={canPin}
                onPin={updatePin}
                pinning={pinning || sorting !== null}
                sort={activeSort}
                pageSize={pageSize}
              />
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

  const { track } = useAnalytics();
  const length = Array.from(text).length;
  const over = length > MAX_BODY;

  function submit() {
    setError(null);
    setHeld(false);
    startTransition(async () => {
      const result = await createComment(postId, text, parentCommentId);
      if (!result.ok) {
        // The text is deliberately not cleared. Brief §45: do not silently lose user-created content.
        setError(result.error ?? t('comments.postFailed'));
        return;
      }
      // The length only; the comment itself never leaves for analytics.
      track('comment_created', {
        postId,
        isReply: Boolean(parentCommentId),
        bodyLength: Array.from(text.trim()).length,
        commentId: result.comment?.id,
      });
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
        {parentCommentId ? t('comments.writeReply') : t('comments.write')}
      </label>
      <textarea
        id={`comment-${parentCommentId ?? 'root'}`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={parentCommentId ? t('comments.replyPlaceholder') : t('comments.placeholder')}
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
          {t('comments.heldNotice')}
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
            {isPending
              ? t('composer.posting')
              : parentCommentId
                ? t('comments.reply')
                : t('comments.submit')}
          </span>
        </button>
      </div>
    </div>
  );
}

function CommentItem({
  postId,
  postLanguage,
  comment,
  reportViewerId,
  reportOptions,
  interactive,
  canPin,
  onPin,
  pinning,
  sort,
  pageSize,
}: {
  postId: string;
  postLanguage?: string;
  comment: CommentView;
  reportViewerId?: string;
  reportOptions: ReasonOption[];
  interactive: boolean;
  canPin: boolean;
  onPin: (commentId: string, pinned: boolean) => Promise<{ ok: boolean; error?: string }>;
  pinning: boolean;
  sort: CommentSort;
  pageSize: number;
}) {
  const { t } = useLocale();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [replying, setReplying] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [hidden, setHidden] = useState(false);
  /** The body fetched with `showMuted`, once the viewer chose to see a collapsed comment. */
  const [revealed, setRevealed] = useState<string | null>(null);
  const body = comment.body ?? revealed;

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
        {t('comments.deleted')}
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
        setError(result.error ?? t('post.reactionFailed'));
      }
    });
  }

  function reveal() {
    setError(null);
    startTransition(async () => {
      const result = await revealMutedComment(postId, comment.id, sort, pageSize);
      if (result.ok && result.body !== undefined) {
        setRevealed(result.body);
      } else {
        setError(result.error ?? t('comments.revealFailed'));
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
        setError(result.error ?? t('post.actionFailed'));
      }
    });
  }

  return (
    // A logical margin, so a reply indents from the reading edge — the right, in a right-to-left layout.
    <div style={{ marginInlineStart: `${indent * 24}px` }}>
      {body === null ? (
        // Collapsed by the viewer's own muted words. Nothing of the comment is drawn — not even its author,
        // whose name can be the very thing muted — until the viewer asks.
        <div
          className={`flex flex-wrap items-center gap-6 py-12 text-xs text-text-muted ${
            comment.depth > 0 ? 'border-s border-border ps-12' : ''
          }`}
        >
          <span>{t('comments.collapsedMuted')}</span>
          {interactive ? <span aria-hidden="true">·</span> : null}
          {interactive ? (
            <button
              type="button"
              onClick={reveal}
              disabled={isPending}
              className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
            >
              <span aria-live="polite">
                {isPending ? t('common.loading') : t('comments.showMuted')}
              </span>
            </button>
          ) : null}
          {error ? (
            <span role="alert" className="basis-full text-danger">
              {error}
            </span>
          ) : null}
        </div>
      ) : (
        <article className={`py-12 ${comment.depth > 0 ? 'border-s border-border ps-12' : ''}`}>
          <header className="flex items-start gap-8">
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
                    <span aria-hidden="true">📌 </span>
                    <span>{t('comments.pinned')}</span>
                  </span>
                ) : null}
              </p>

              {/*
              `pendingReview` can only be true for the viewer's own comment — a held comment belonging
              to somebody else is not returned at all. So this label always means "yours, waiting", and
              showing it is what makes the hold honest rather than a shadow ban.
            */}
              {comment.pendingReview ? (
                <p className="mt-4 text-2xs text-warning">{t('comments.pendingOwn')}</p>
              ) : null}

              {hidden ? (
                <p className="mt-4 text-2xs text-text-muted">{t('comments.hiddenNotice')}</p>
              ) : null}

              {comment.collapsed ? (
                <p className="mt-4 text-2xs text-text-muted">{t('comments.shownMuted')}</p>
              ) : null}

              {interactive && body?.trim() ? (
                <div className="mt-4">
                  <Translatable
                    targetType="COMMENT"
                    targetId={comment.id}
                    language={postLanguage}
                    sourceRevision={comment.editedAt}
                  >
                    <p className="whitespace-pre-wrap text-base text-text">{body}</p>
                  </Translatable>
                </div>
              ) : (
                <p className="mt-4 whitespace-pre-wrap text-base text-text">{body}</p>
              )}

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
                    aria-label={liked ? t('post.removeReaction') : t('comments.like')}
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
                      {t('comments.reply')}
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
                      {t('comments.delete')}
                    </button>
                  ) : null}

                  {reportViewerId &&
                  comment.authorId !== reportViewerId &&
                  !comment.isOwn &&
                  comment.state === 'PUBLISHED' &&
                  !comment.pendingReview &&
                  !hidden ? (
                    <ReportDialog
                      key={`${reportViewerId}:${comment.id}`}
                      targetType="COMMENT"
                      targetId={comment.id}
                      expectedViewerId={reportViewerId}
                      targetLabel={t('reportHistory.commentTarget')}
                      sourceSurface="COMMENT_THREAD"
                      reasons={reportOptions}
                      compact
                    />
                  ) : null}

                  {/*
                  Pin: the post author, a root comment, and one that is published — the server refuses a held
                  comment. The server returns the exact order after pinning, which may also unpin another.
                */}
                  {canPin && comment.depth === 0 && !comment.pendingReview && !hidden ? (
                    <button
                      type="button"
                      onClick={() =>
                        run(
                          () => onPin(comment.id, !comment.pinned),
                          () => undefined,
                        )
                      }
                      disabled={isPending || pinning}
                      aria-pressed={comment.pinned}
                      className="nx-btn-ghost min-h-0 px-8 py-4 text-xs"
                    >
                      {comment.pinned ? t('comments.unpin') : t('comments.pin')}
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
                          {t('comments.approve')}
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
                          {t('post.hide')}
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
      )}

      {comment.replies && comment.replies.length > 0 ? (
        <ul>
          {comment.replies.map((reply) => (
            <li key={reply.id}>
              <CommentItem
                postId={postId}
                postLanguage={postLanguage}
                comment={reply}
                reportViewerId={reportViewerId}
                reportOptions={reportOptions}
                interactive={interactive}
                canPin={canPin}
                onPin={onPin}
                pinning={pinning}
                sort={sort}
                pageSize={pageSize}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
