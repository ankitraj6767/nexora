'use client';

import type { ReasonOption } from '@/lib/types';
import { ReportDialog } from '@/app/(app)/ReportDialog';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { CommentView, CommentGifConfig, MediaView } from '@/lib/types';
import { absoluteTime, compactCount, relativeTime } from '@/lib/format';
import { Avatar } from '@/app/(app)/Avatar';
import { useAnalytics } from '@/app/_analytics/AnalyticsProvider';
import { useLocale } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import {
  approveComment,
  deleteComment,
  hideComment,
  pinComment,
  reactToComment,
  revealMutedComment,
} from './comment-actions';
import { Translatable } from '@/app/_post/Translatable';
import { commentThreadFingerprint } from './comment-thread-fingerprint';
import { readConfirmedGifThread, readSortedComments } from './comment-sort-actions';
import { useReactionViewer } from '@/app/_post/reactions';
import { useCommentSubmission } from './useCommentSubmission';
import { CommentGif, CommentGifAttachment } from './CommentGif';
import { useCommentReaction, useCommentRowOperation } from './useCommentRowOperation';
import { confirmedCommentReaction } from '@/lib/comment-receipt';
import {
  CommentEditControl,
  useCommentEditProjection,
  useRetiredCommentDraft,
  type RecoveredCommentDraft,
} from './CommentEditControl';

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
  viewerId,
  editWindowSeconds,
  gifConfig,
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
  nextCursor,
}: {
  postId: string;
  /**
   * The post's language tag. Comments carry none of their own, so "See translation" on a comment is offered by
   * the conversation's language; the provider detects the comment's actual language.
   */
  postLanguage?: string;
  comments: CommentView[];
  viewerId?: string;
  editWindowSeconds?: number;
  gifConfig?: CommentGifConfig | null;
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
  nextCursor?: string;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const activeViewer = useReactionViewer();
  const ownerScope = JSON.stringify([postId, viewerId, activeViewer, interactive]);
  const recoveryScope = useRef({ key: ownerScope, epoch: 0 });
  if (recoveryScope.current.key !== ownerScope)
    recoveryScope.current = { key: ownerScope, epoch: recoveryScope.current.epoch + 1 };
  const recoveryEpoch = recoveryScope.current.epoch;
  const [recovery, setRecovery] = useState<{
    epoch: number;
    drafts: RecoveredCommentDraft[];
  } | null>(null);
  if (recovery && recovery.epoch !== recoveryEpoch) setRecovery(null);
  function recoverDraft(draft: RecoveredCommentDraft) {
    if (
      !viewerId ||
      viewerId !== activeViewer ||
      !interactive ||
      recoveryScope.current.epoch !== recoveryEpoch
    )
      return;
    setRecovery((old) => ({
      epoch: recoveryEpoch,
      drafts: [...(old?.epoch === recoveryEpoch ? old.drafts : []), draft],
    }));
  }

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
    sourceCursor?: string;
    handoffCursor?: string;
    paginationRetired?: boolean;
    owner?: string;
    postId: string;
    sort: CommentSort;
    thread: CommentView[];
    nextCursor?: string;
  } | null>(null);
  const [pendingSort, setPendingSort] = useState<{
    postId: string;
    source: string;
    candidate: CommentSort;
    nextCursor?: string;
  } | null>(null);
  const [sortFailure, setSortFailure] = useState<{
    postId: string;
    source: string;
    nextCursor?: string;
  } | null>(null);
  const sorting =
    pendingSort?.postId === postId &&
    pendingSort.source === source &&
    pendingSort.nextCursor === nextCursor
      ? pendingSort.candidate
      : null;
  const sortError =
    sortFailure?.postId === postId &&
    sortFailure.source === source &&
    sortFailure.nextCursor === nextCursor;
  if (pendingSort && sorting === null) setPendingSort(null);
  if (sortFailure && !sortError) setSortFailure(null);
  const requestId = useRef(0);
  const moreEpoch = useRef(0);
  const scope = useRef({ postId, source, nextCursor });
  useEffect(() => {
    scope.current = { postId, source, nextCursor };
    return () => {
      requestId.current += 1;
      moreEpoch.current += 1;
    };
  }, [postId, source, nextCursor]);
  // A delayed server render may catch up to the locally selected sort using precisely the
  // unpinned/pre-mutation rows that were visible before the confirmed write. That exact
  // handoff is not a new authoritative comment state. Any other viewer-filtered change,
  // permission change, actual acknowledgment, or route change retires the projection.
  const snapshot =
    threadSnapshot &&
    (threadSnapshot.owner === undefined ||
      (threadSnapshot.owner === viewerId && activeViewer === viewerId)) &&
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
  // The visible pin/GIF/sort confirmation can remain the exact native receipt, but an
  // incoming cursor replacement retires its continuation. The opaque boundary itself
  // is provenance even when the first visible rows are identical.
  const cursorCompatible =
    !snapshot ||
    (snapshot.source === source && snapshot.sourceCursor === nextCursor) ||
    (snapshot.handoffSource === source && snapshot.handoffCursor === nextCursor);
  const snapshotRetired = Boolean(snapshot && (!cursorCompatible || snapshot.paginationRetired));
  if (snapshot && !cursorCompatible && !snapshot.paginationRetired)
    setThreadSnapshot({ ...snapshot, paginationRetired: true });
  const activeSort = snapshot?.sort ?? sort;
  const rows = snapshot?.thread ?? comments;
  const firstCursor = snapshot ? snapshot.nextCursor : nextCursor;
  const continuationKey = JSON.stringify([
    viewerId,
    activeViewer,
    interactive,
    activeSort,
    routeSort,
    firstCursor,
    nextCursor,
    snapshotRetired,
    commentThreadFingerprint(postId, activeSort, interactive, canComment, canPin, rows),
  ]);
  type LaterPage = { origin: string; thread: CommentView[]; nextCursor?: string };
  const [more, setMore] = useState<{ key: string; pages: LaterPage[]; retired?: boolean } | null>(
    null,
  );
  const [moreError, setMoreError] = useState<string | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const moreLock = useRef(false);
  const liveContinuation = useRef({ key: continuationKey, sorting });
  liveContinuation.current = { key: continuationKey, sorting };
  const laterPages = more?.key === continuationKey ? more.pages : [];
  if (more && more.key !== continuationKey) setMore(null);
  const retiredMore = snapshotRetired || (more?.key === continuationKey && more.retired);
  const continuation = retiredMore
    ? undefined
    : laterPages.length
      ? laterPages.at(-1)?.nextCursor
      : firstCursor;
  const shown = [
    ...rows.map((comment) => ({ comment, origin: undefined as string | undefined })),
    ...laterPages.flatMap((page) =>
      page.thread.map((comment) => ({ comment, origin: page.origin })),
    ),
  ];
  const total = countComments(shown.map(({ comment }) => comment));
  function uniquePages(pages: LaterPage[]) {
    const seen = new Set<string>();
    function visit(items: CommentView[]): boolean {
      return items.every((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return !item.replies || visit(item.replies);
      });
    }
    return visit(rows) && pages.every((page) => visit(page.thread));
  }
  async function loadMore() {
    if (
      !continuation ||
      moreLock.current ||
      sorting ||
      activeSort !== routeSort ||
      pinInFlight.current ||
      (interactive && activeViewer !== viewerId)
    )
      return;
    const captured = continuationKey,
      origin = continuation,
      epoch = ++moreEpoch.current,
      initialHref = window.location.href;
    moreLock.current = true;
    setMoreBusy(true);
    setMoreError(null);
    try {
      const result = await readSortedComments(postId, activeSort, pageSize, origin);
      if (
        liveContinuation.current.key !== captured ||
        liveContinuation.current.sorting ||
        pinInFlight.current ||
        moreEpoch.current !== epoch ||
        window.location.href !== initialHref
      )
        return;
      if (!result.ok || result.sort !== activeSort) {
        if (!result.ok && result.denied)
          window.location.replace(
            activeSort === 'OLDEST' ? `/p/${postId}` : `/p/${postId}?sort=${activeSort}`,
          );
        else setMoreError(captured);
        return;
      }
      const pages = [
        ...laterPages,
        { origin, thread: result.thread, nextCursor: result.nextCursor },
      ];
      if (
        (result.nextCursor && pages.some((page) => page.origin === result.nextCursor)) ||
        !uniquePages(pages)
      ) {
        setMoreError(captured);
        return;
      }
      setMore({ key: captured, pages });
    } catch {
      if (
        liveContinuation.current.key === captured &&
        moreEpoch.current === epoch &&
        window.location.href === initialHref
      )
        setMoreError(captured);
    } finally {
      moreLock.current = false;
      setMoreBusy(false);
    }
  }
  const gifReadSequence = useRef(0);
  const gifScope = { postId, viewerId, activeViewer, source, nextCursor, sort: routeSort };
  const gifScopeRef = useRef(gifScope);
  gifScopeRef.current = gifScope;
  const [gifNotice, setGifNotice] = useState<
    (typeof gifScope & { phase: 'reading' | 'review' }) | null
  >(null);
  const currentGifNotice =
    gifNotice?.postId === postId &&
    gifNotice.viewerId === viewerId &&
    gifNotice.activeViewer === activeViewer &&
    activeViewer === viewerId &&
    gifNotice.source === source &&
    gifNotice.nextCursor === nextCursor &&
    gifNotice.sort === routeSort
      ? gifNotice
      : null;

  if (gifNotice && !currentGifNotice) {
    gifReadSequence.current++;
    setGifNotice(null);
  }

  function retireGifRead() {
    moreEpoch.current++;
    gifReadSequence.current++;
    if (currentGifNotice?.phase === 'reading')
      setGifNotice({ ...currentGifNotice, phase: 'review' });
  }

  async function reconcileGif(comment: CommentView, originCursor?: string) {
    const assetId = comment.gif?.id;
    if (!viewerId || activeViewer !== viewerId || !assetId || !canComment) return;
    const captured = gifScope;
    moreEpoch.current++;
    const sequence = ++gifReadSequence.current;
    setGifNotice({ ...captured, phase: 'reading' });
    if (pinInFlight.current || sorting !== null || activeSort !== routeSort) {
      setGifNotice({ ...captured, phase: 'review' });
      return;
    }
    const initialPath = window.location.pathname;
    const current = () => {
      const live = gifScopeRef.current;
      return (
        gifReadSequence.current === sequence &&
        live.postId === captured.postId &&
        live.viewerId === captured.viewerId &&
        live.activeViewer === captured.viewerId &&
        live.source === captured.source &&
        live.nextCursor === captured.nextCursor &&
        live.sort === captured.sort &&
        window.location.pathname === initialPath &&
        currentRouteSort() === captured.sort &&
        !pinInFlight.current
      );
    };
    try {
      const result = await readConfirmedGifThread(
        {
          postId,
          viewerId,
          commentId: comment.id,
          parentCommentId: comment.parentCommentId ?? undefined,
          body: comment.body ?? '',
          gifMediaId: assetId,
        },
        activeSort,
        pageSize,
        ...(originCursor ? [originCursor] : []),
      );
      if (!current()) return;
      if (result.ok && result.sort === captured.sort) {
        if (originCursor) {
          const at = laterPages.findIndex((page) => page.origin === originCursor);
          const pages =
            at < 0
              ? []
              : [
                  ...laterPages.slice(0, at),
                  { origin: originCursor, thread: result.thread, nextCursor: result.nextCursor },
                ];
          if (
            liveContinuation.current.key !== continuationKey ||
            at < 0 ||
            !uniquePages(pages) ||
            (result.nextCursor && pages.some((page) => page.origin === result.nextCursor))
          ) {
            setGifNotice({ ...captured, phase: 'review' });
            return;
          }
          setMore({ key: continuationKey, pages });
          setGifNotice(null);
          return;
        }
        setThreadSnapshot({
          source,
          sourceCursor: nextCursor,
          owner: viewerId,
          postId,
          sort: captured.sort,
          thread: result.thread,
          nextCursor: result.nextCursor,
        });
        setGifNotice(null);
      } else {
        setGifNotice({ ...captured, phase: 'review' });
      }
    } catch {
      if (current()) setGifNotice({ ...captured, phase: 'review' });
    }
  }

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
    retireGifRead();
    const id = ++requestId.current;
    const initialPath = window.location.pathname;
    const initialHref = window.location.href;
    setPendingSort({ postId, source, nextCursor, candidate });
    setSortFailure(null);
    const current = () =>
      requestId.current === id &&
      scope.current.postId === postId &&
      scope.current.source === source &&
      scope.current.nextCursor === nextCursor &&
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
        setSortFailure({ postId, source, nextCursor });
        return;
      }
      if (result.sort !== candidate) {
        setSortFailure({ postId, source, nextCursor });
        return;
      }
      // The authorized read succeeded: change selection, rows, and the shareable URL together.
      // This preserves the existing composer/draft and scroll rather than replacing the page's Flight tree.
      window.history.replaceState(null, '', href);
      setThreadSnapshot({
        source,
        sourceCursor: nextCursor,
        postId,
        sort: candidate,
        thread: result.thread,
        nextCursor: result.nextCursor,
      });
    } catch {
      if (current()) setSortFailure({ postId, source, nextCursor });
    } finally {
      if (current()) setPendingSort(null);
    }
  }

  async function updatePin(commentId: string, pinned: boolean, originCursor?: string) {
    if (!viewerId) return { ok: false, code: 'COMMENT_SCOPE_CHANGED' };
    if (pinInFlight.current || sorting !== null) return { ok: false };
    retireGifRead();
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
      const result = await pinComment(
        postId,
        commentId,
        pinned,
        activeSort,
        pageSize,
        viewerId,
        ...(originCursor ? [originCursor] : []),
      );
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
            sourceCursor: nextCursor,
            handoffCursor: firstCursor,
            postId,
            sort: activeSort,
            thread: result.thread,
            nextCursor: result.nextCursor,
          });
        } else {
          setMore({ key: continuationKey, pages: [], retired: true });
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
          {total === 0 || continuation || retiredMore
            ? t('comments.heading')
            : t('post.commentCount', { count: total })}
        </h2>
        {sorts.length > 1 && (shown.length > 0 || continuation) ? (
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

      {canComment && viewerId ? (
        <CommentComposer
          postId={postId}
          viewerId={viewerId}
          gifConfig={gifConfig}
          onConfirmedGif={reconcileGif}
        />
      ) : (
        // Stated rather than a disabled box. A greyed-out textarea does not explain itself, and the
        // server already wrote the reason.
        <p className="nx-card p-16 text-sm text-text-muted">
          {closedReason ?? t('comments.closed')}
        </p>
      )}

      {currentGifNotice ? (
        <div role="status" className="nx-card space-y-4 p-12 text-sm text-text-muted">
          <p>
            {t(
              currentGifNotice.phase === 'reading'
                ? 'comments.gifConfirmedReading'
                : 'comments.gifConfirmedReview',
            )}
          </p>
          {currentGifNotice.phase === 'review' ? (
            <a
              href={
                activeSort === 'OLDEST'
                  ? `/p/${postId}#comments-heading`
                  : `/p/${postId}?sort=${activeSort}#comments-heading`
              }
              target="_blank"
              rel="noreferrer"
              className="nx-focusable text-sm underline"
            >
              {t('comments.reviewThread')}
            </a>
          ) : null}
        </div>
      ) : null}

      {recovery?.epoch === recoveryEpoch && recovery.drafts.length ? (
        <section className="nx-card space-y-8 p-12" aria-label={t('comments.recoveredDraft')}>
          <p>{t('comments.recoveredDraft')}</p>
          {recovery.drafts.map((draft, index) => (
            <div key={index}>
              {draft.text ? (
                <p className="whitespace-pre-wrap break-words select-text">{draft.text}</p>
              ) : null}
              {draft.attachment ? <p>{t('comments.recoveredAttachment')}</p> : null}
            </div>
          ))}
          <a
            href={`/p/${postId}?sort=${activeSort}#comments-heading`}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable underline"
          >
            {t('comments.reviewThread')}
          </a>
          <button type="button" className="nx-btn-ghost" onClick={() => setRecovery(null)}>
            {t('common.close')}
          </button>
        </section>
      ) : null}

      {shown.length === 0 && !continuation ? (
        currentGifNotice ? null : (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t('comments.empty')}
            {canComment ? ` ${t('comments.beFirst')}` : ''}
          </p>
        )
      ) : (
        <ul className="space-y-4">
          {shown.map(({ comment, origin }) => (
            <li key={comment.id}>
              <CommentItem
                postId={postId}
                postLanguage={postLanguage}
                comment={comment}
                viewerId={viewerId}
                editWindowSeconds={editWindowSeconds}
                gifConfig={gifConfig}
                reportOptions={reportOptions}
                interactive={interactive}
                canPin={canPin}
                onPin={(id, pinned) => updatePin(id, pinned, origin)}
                onConfirmedGif={(row) => reconcileGif(row, origin)}
                pinning={pinning || sorting !== null}
                sort={activeSort}
                pageSize={pageSize}
                onRecoverDraft={origin ? recoverDraft : undefined}
                originCursor={origin}
              />
            </li>
          ))}
        </ul>
      )}
      {moreError === continuationKey ? (
        <p role="alert" className="text-sm text-danger">
          {t('graphList.loadMoreFailed')}
        </p>
      ) : null}
      {retiredMore ? (
        <a
          href={activeSort === 'OLDEST' ? `/p/${postId}` : `/p/${postId}?sort=${activeSort}`}
          target="_blank"
          rel="noreferrer"
          className="nx-btn-secondary"
        >
          {t('comments.reviewThread')}
        </a>
      ) : continuation ? (
        <button
          type="button"
          disabled={moreBusy || pinning || sorting !== null}
          onClick={() => void loadMore()}
          className="nx-btn-secondary"
        >
          {moreBusy ? t('common.loading') : t('graphList.loadMore')}
        </button>
      ) : laterPages.length ? (
        <p className="text-sm text-text-muted">{t('common.endOfList')}</p>
      ) : null}
    </section>
  );
}

/** Counts a thread including replies, so the heading matches what is on screen. */
function countComments(comments: CommentView[]): number {
  return comments.reduce((sum, comment) => sum + 1 + countComments(comment.replies ?? []), 0);
}

function CommentComposer({
  postId,
  viewerId,
  parentCommentId,
  onDone,
  onConfirmedGif,
  onRecoverDraft,
  focusRequested = false,
  gifConfig,
}: {
  postId: string;
  viewerId: string;
  parentCommentId?: string;
  onDone?: () => void;
  onConfirmedGif?: (comment: CommentView) => void;
  onRecoverDraft?: (draft: RecoveredCommentDraft) => void;
  focusRequested?: boolean;
  gifConfig?: CommentGifConfig | null;
}) {
  const { t } = useLocale();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusRequested) fieldRef.current?.focus();
  }, [focusRequested]);
  const { track } = useAnalytics();
  const submission = useCommentSubmission({
    postId,
    viewerId,
    parentCommentId,
    gifAllowed: Boolean(gifConfig),
    onConfirmed: (comment) => {
      clearRecovery();
      track('comment_created', {
        postId,
        isReply: Boolean(parentCommentId),
        bodyLength: Array.from(comment.body ?? '').length,
        commentId: comment.id,
      });
      if (comment.gif) onConfirmedGif?.(comment);
      if (!comment.pendingReview) onDone?.();
    },
  });
  const { text, error, held, pending, unconfirmed, frozen, length } = submission;
  const clearRecovery = useRetiredCommentDraft(
    {
      text,
      attachment: Boolean(submission.gifAssetId) || submission.gifBusy || submission.gifError,
    },
    onRecoverDraft,
  );
  const over = length > MAX_BODY;
  if (!submission.ownerMatches) return null;

  return (
    <div className={parentCommentId ? 'mt-8' : 'nx-card p-16'}>
      <label htmlFor={`comment-${parentCommentId ?? 'root'}`} className="sr-only">
        {parentCommentId ? t('comments.writeReply') : t('comments.write')}
      </label>
      <textarea
        id={`comment-${parentCommentId ?? 'root'}`}
        ref={fieldRef}
        value={text}
        onChange={(event) => submission.change(event.target.value)}
        readOnly={frozen}
        placeholder={parentCommentId ? t('comments.replyPlaceholder') : t('comments.placeholder')}
        rows={parentCommentId ? 2 : 3}
        // No maxLength: it truncates a paste silently, which loses text without saying so.
        className="nx-input resize-y"
      />

      <CommentGifAttachment
        postId={postId}
        viewerId={viewerId}
        submission={submission}
        capabilities={gifConfig}
      />
      {error ? (
        <p role="alert" className="mt-8 text-sm text-danger">
          {error}
        </p>
      ) : null}

      {unconfirmed ? (
        <div className="mt-8 space-y-4">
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
          <button
            type="button"
            onClick={() => {
              clearRecovery();
              submission.discard();
              onDone();
            }}
            disabled={frozen}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        ) : null}

        <button
          type="button"
          onClick={submission.submit}
          disabled={!submission.canSubmit}
          className="nx-btn-primary px-20"
        >
          <span aria-live="polite">
            {pending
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
  comment: sourceComment,
  viewerId,
  editWindowSeconds,
  gifConfig,
  reportOptions,
  interactive,
  canPin,
  onPin,
  onConfirmedGif,
  pinning,
  sort,
  pageSize,
  originCursor,
  onRecoverDraft,
}: {
  postId: string;
  postLanguage?: string;
  comment: CommentView;
  viewerId?: string;
  editWindowSeconds?: number;
  gifConfig?: CommentGifConfig | null;
  reportOptions: ReasonOption[];
  interactive: boolean;
  canPin: boolean;
  onPin: (
    commentId: string,
    pinned: boolean,
  ) => Promise<{ ok: boolean; error?: string; code?: string }>;
  onConfirmedGif: (comment: CommentView) => void;
  pinning: boolean;
  sort: CommentSort;
  pageSize: number;
  originCursor?: string;
  onRecoverDraft?: (draft: RecoveredCommentDraft) => void;
}) {
  const { t } = useLocale();
  const { comment, accept: acceptEdit } = useCommentEditProjection(sourceComment, viewerId);
  const [editOpen, setEditOpen] = useState(false);
  const operation = useCommentRowOperation(postId, comment.id, viewerId);
  const { reaction, accept } = useCommentReaction(comment);
  const [revealPending, setRevealPending] = useState(false);
  const revealLock = useRef(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [replying, setReplying] = useState(false);
  const [replyMounted, setReplyMounted] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [revealed, setRevealed] = useState<{
    source: string;
    body: string;
    gif?: MediaView;
    gifUnavailable?: true;
  } | null>(null);
  const revealSource = JSON.stringify([
    viewerId,
    comment.id,
    comment.createdAt,
    comment.editedAt,
    comment.collapsed,
    comment.body,
    comment.state,
  ]);
  const selectedReveal = revealed?.source === revealSource ? revealed : null;
  const body = comment.body ?? selectedReveal?.body ?? null;
  const liked = Boolean(reaction.own);
  const indent = Math.min(comment.depth, MAX_VISUAL_DEPTH);
  const isPending = operation.frozen || revealPending || editOpen;
  const error = operation.error ?? revealError;
  const allowControls = interactive && operation.ownerMatches;
  if (interactive && viewerId && !operation.ownerMatches) return null;

  if (removed) {
    return (
      <p aria-live="polite" className="py-8 text-sm text-text-muted">
        {t('comments.deleted')}
      </p>
    );
  }

  function toggleReaction() {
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

  function reveal() {
    if (!viewerId || !operation.ownerMatches || revealLock.current || operation.frozen) return;
    revealLock.current = true;
    setRevealPending(true);
    setRevealError(null);
    void (async () => {
      try {
        const result = await revealMutedComment(
          postId,
          comment.id,
          sort,
          pageSize,
          viewerId,
          ...(originCursor ? [originCursor] : []),
        );
        if (result.ok && typeof result.body === 'string')
          setRevealed({
            source: revealSource,
            body: result.body,
            gif: result.gif,
            gifUnavailable: result.gifUnavailable,
          });
        else setRevealError(result.error ?? t('comments.revealFailed'));
      } catch {
        setRevealError(t('comments.revealFailed'));
      } finally {
        revealLock.current = false;
        setRevealPending(false);
      }
    })();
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
          {allowControls ? <span aria-hidden="true">·</span> : null}
          {allowControls ? (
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

              {allowControls && body?.trim() ? (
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

              {!hidden && (!comment.collapsed || selectedReveal) ? (
                <CommentGif
                  key={
                    (comment.collapsed ? selectedReveal?.gif?.id : comment.gif?.id) ?? comment.id
                  }
                  media={comment.collapsed ? selectedReveal?.gif : comment.gif}
                  unavailable={
                    comment.collapsed ? selectedReveal?.gifUnavailable : comment.gifUnavailable
                  }
                />
              ) : null}

              {operation.unconfirmed ? (
                <div className="mt-8 space-y-4">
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
                <p role="alert" className="mt-8 text-xs text-danger">
                  {error}
                </p>
              ) : null}

              {allowControls ? (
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
                    {reaction.count > 0 ? <span>{compactCount(reaction.count)}</span> : null}
                  </button>

                  {comment.canReply ? (
                    <button
                      type="button"
                      onClick={() => {
                        setReplyMounted(true);
                        setReplying(!replying);
                      }}
                      className="nx-btn-ghost min-h-0 px-8 py-4 text-xs"
                      aria-expanded={replying}
                      disabled={isPending}
                    >
                      {t('comments.reply')}
                    </button>
                  ) : null}

                  {viewerId && comment.isOwn && comment.authorId === viewerId ? (
                    <CommentEditControl
                      comment={comment}
                      viewerId={viewerId}
                      windowSeconds={editWindowSeconds}
                      disabled={operation.frozen || revealPending}
                      onSaved={acceptEdit}
                      onEditingChange={setEditOpen}
                      onRecoverDraft={onRecoverDraft}
                    />
                  ) : null}
                  {comment.isOwn ? (
                    <button
                      type="button"
                      onClick={() =>
                        operation.run(
                          () => deleteComment(postId, comment.id, viewerId ?? ''),
                          () => setRemoved(true),
                        )
                      }
                      disabled={isPending}
                      className="nx-btn-ghost min-h-0 px-8 py-4 text-xs text-danger hover:text-danger"
                    >
                      {t('comments.delete')}
                    </button>
                  ) : null}

                  {!isPending &&
                  viewerId &&
                  comment.authorId !== viewerId &&
                  !comment.isOwn &&
                  comment.state === 'PUBLISHED' &&
                  !comment.pendingReview &&
                  !hidden ? (
                    <ReportDialog
                      key={`${viewerId}:${comment.id}`}
                      targetType="COMMENT"
                      targetId={comment.id}
                      expectedViewerId={viewerId}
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
                  {canPin &&
                  comment.depth === 0 &&
                  comment.state === 'PUBLISHED' &&
                  !comment.pendingReview &&
                  !hidden ? (
                    <button
                      type="button"
                      onClick={() =>
                        operation.run(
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
                            operation.run(
                              () => approveComment(postId, comment.id, viewerId ?? ''),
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
                            operation.run(
                              () => hideComment(postId, comment.id, viewerId ?? ''),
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
              ) : reaction.count > 0 ? (
                <p className="mt-4 text-xs text-text-muted">
                  <span aria-hidden="true">♥ </span>
                  {compactCount(reaction.count)}
                </p>
              ) : null}

              {replyMounted && viewerId && comment.canReply ? (
                <div hidden={!replying} className={replying ? undefined : 'hidden'}>
                  <CommentComposer
                    gifConfig={gifConfig}
                    postId={postId}
                    viewerId={viewerId}
                    parentCommentId={comment.id}
                    onDone={() => setReplying(false)}
                    onConfirmedGif={onConfirmedGif}
                    focusRequested={replying}
                    onRecoverDraft={onRecoverDraft}
                  />
                </div>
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
                viewerId={viewerId}
                editWindowSeconds={editWindowSeconds}
                gifConfig={gifConfig}
                reportOptions={reportOptions}
                interactive={interactive}
                canPin={canPin}
                onPin={onPin}
                onConfirmedGif={onConfirmedGif}
                pinning={pinning}
                sort={sort}
                pageSize={pageSize}
                originCursor={originCursor}
                onRecoverDraft={onRecoverDraft}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
