import Link from 'next/link';
import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { ErrorNote } from '@/components/ui';
import { CommentGifPreview } from '@/components/CommentGifPreview';
import { checkedComments, validCommentCursor, postIdentity } from './insights-receipt';
import { relativeTime } from '@/lib/format';
import type { CommentView } from '@/lib/types';
import { HeldCommentCard } from '../../comments/HeldCommentCard';
import { ModerationButton, ModerationGroup } from '../../comments/ModerationButton';
import {
  deleteComment,
  hideComment,
  restrictAccount,
  setCommentPinned,
} from '../../comments/actions';

const PAGE_SIZE = 20;
const SORTS = [
  ['NEWEST', 'Newest'],
  ['RELEVANT', 'Relevant'],
  ['OLDEST', 'Oldest'],
  ['MOST_LIKED', 'Most liked'],
] as const;
type CommentSort = (typeof SORTS)[number][0];
function selectedSort(raw: unknown): CommentSort | null {
  return raw === undefined ? 'NEWEST' : (SORTS.find(([key]) => raw === key)?.[0] ?? null);
}
function threadHref(postId: string, sort: CommentSort, cursor?: string) {
  const query = new URLSearchParams();
  if (cursor) query.set('comments', cursor);
  if (sort !== 'NEWEST') query.set('commentSort', sort);
  const suffix = query.toString();
  return `/content/${postId}${suffix ? '?' + suffix : ''}`;
}

/**
 * Comment management for one post: its held queue, then its published comments in the selected native order with hide, pin,
 * delete and restrict.
 *
 * Every control is gated on the server's own `canModerate` (true when the viewer wrote the post) rather than on
 * anything the studio infers. A page post published by another admin of the page is therefore read-only here —
 * the comment routes authorize on the post's author, and offering controls they would refuse is the defect this
 * avoids. The held queue answers `404` to a non-author, which is rendered as that explanation.
 *
 * The thread's next-page cursor travels in `X-Next-Cursor` (the body is a bare array), carried in
 * `?comments=` so the post's other panels are untouched by paging.
 */
export async function PostComments({
  postId,
  cursor,
  sort: rawSort,
}: {
  postId: string;
  cursor?: string | string[];
  sort?: string | string[];
}) {
  if (!postIdentity(postId)) return <ErrorNote message="The post could not be confirmed." />;
  const encoded = encodeURIComponent(postId);
  const sort = selectedSort(rawSort);
  const read = { expectedStatus: 200, cache: 'no-store' as const };
  let held: CommentView[] | null = null;
  let heldDenied = false;
  try {
    held = checkedComments(
      await api<unknown>(`/api/v1/posts/${encoded}/comments/held`, read),
      postId,
      true,
    );
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.isForbidden)) heldDenied = true;
    else if (error instanceof ApiError && error.isUnauthenticated) await redirectUnauthenticated();
  }
  const query = new URLSearchParams({ sort: sort ?? 'NEWEST', limit: String(PAGE_SIZE) });
  if (validCommentCursor(cursor)) query.set('cursor', cursor);
  let thread: CommentView[] | null = null;
  let cursorInvalid = cursor !== undefined && !validCommentCursor(cursor);
  const paging: { next: string | null } = { next: null };
  if (sort !== null && !cursorInvalid) {
    try {
      thread = checkedComments(
        await api<unknown>(`/api/v1/posts/${encoded}/comments?${query.toString()}`, {
          ...read,
          onHeaders: (headers) => {
            paging.next = headers.get('X-Next-Cursor');
          },
        }),
        postId,
        false,
      );
    } catch (error) {
      if (error instanceof ApiError && error.isUnauthenticated) await redirectUnauthenticated();
      if (error instanceof ApiError && error.code === 'INVALID_CURSOR') cursorInvalid = true;
    }
  }
  const nextCursor = validCommentCursor(paging.next) ? paging.next : null;
  const invalidNext = paging.next !== null && (nextCursor === null || nextCursor === cursor);
  if (invalidNext) thread = null;
  const rows = thread?.flatMap((root) => [root, ...root.replies]) ?? null;
  // A true comment flag is not enough when the independent scoped author queue is unconfirmed.
  const canModerate = held !== null;

  return (
    <section aria-labelledby="post-comments" className="mt-32">
      <h2
        id="post-comments"
        className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted"
      >
        Comments
      </h2>

      {heldDenied ? (
        <p className="mb-16 text-sm text-text-muted">
          Only the person who published this post can moderate its comments.
        </p>
      ) : held === null ? (
        <ErrorNote message="The held comment queue could not be confirmed. Moderation controls are withheld." />
      ) : held.length > 0 ? (
        <div className="mb-24">
          <h3 className="mb-8 text-sm font-medium text-text">Waiting for review ({held.length})</h3>
          <div className="space-y-12">
            {held.map((comment) => (
              <HeldCommentCard
                key={comment.id}
                showPost={false}
                comment={{
                  commentId: comment.id,
                  postId: comment.postId,
                  authorId: comment.authorId,
                  authorHandle: comment.authorHandle,
                  authorDisplayName: comment.authorDisplayName,
                  body: comment.body,
                  gifPreview: comment.gifPreview,
                  createdAt: comment.createdAt,
                  parentCommentId: comment.parentCommentId,
                }}
              />
            ))}
          </div>
        </div>
      ) : null}

      <form
        action={`/content/${encoded}`}
        method="get"
        className="mb-12 flex flex-wrap items-end gap-8"
      >
        <label className="flex flex-col gap-4 text-sm">
          Published comment order
          <select name="commentSort" defaultValue={sort ?? 'NEWEST'} className="nx-input">
            {SORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="nx-btn-secondary">
          Apply order
        </button>
      </form>
      {rows === null ? (
        <ErrorNote
          message={
            sort === null
              ? 'Choose a supported comment order.'
              : cursorInvalid
                ? sort === 'NEWEST'
                  ? 'This comment page is no longer available. Return to the newest comments.'
                  : 'This comment page is no longer available. Return to the first comments in this order.'
                : 'The current comment list could not be confirmed.'
          }
        />
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-muted">
          {nextCursor
            ? 'No published comments on this page. More comments may be available.'
            : cursor
              ? 'No more comments.'
              : 'No published comments on this post yet.'}
        </p>
      ) : (
        <ul className="space-y-8">
          {rows.map((comment) => (
            <li
              key={comment.id}
              className={`nx-card p-12 ${comment.depth > 0 ? 'ml-24' : ''}`}
              aria-label={`Comment from ${commenter(comment)}`}
            >
              <div className="mb-4 flex flex-wrap items-center gap-8 text-xs text-text-subtle">
                <span className="font-medium text-text">{commenter(comment)}</span>
                <span aria-hidden>·</span>
                <time dateTime={comment.createdAt}>{relativeTime(comment.createdAt)}</time>
                {comment.pinned ? <span className="nx-pill-accent">Pinned</span> : null}
                {comment.editedAt ? <span>edited</span> : null}
              </div>
              {comment.body?.trim() ? (
                <p className="whitespace-pre-wrap break-words text-sm text-text">{comment.body}</p>
              ) : !comment.gifPreview ? (
                <p className="text-sm text-text-subtle">
                  {comment.body == null && comment.collapsed !== false
                    ? 'Collapsed by your muted words.'
                    : 'The comment content could not be confirmed.'}
                </p>
              ) : null}
              {comment.gifPreview ? <CommentGifPreview gif={comment.gifPreview} /> : null}
              {canModerate && comment.canModerate ? (
                <ModerationGroup className="mt-8 flex flex-wrap items-center gap-12">
                  {comment.depth === 0 ? (
                    <ModerationButton
                      action={setCommentPinned}
                      fields={{
                        commentId: comment.id,
                        postId,
                        pinned: comment.pinned ? 'false' : 'true',
                      }}
                      label={comment.pinned ? 'Unpin' : 'Pin'}
                      pendingLabel={comment.pinned ? 'Unpinning…' : 'Pinning…'}
                    />
                  ) : null}
                  {!comment.isOwn ? (
                    <ModerationButton
                      action={hideComment}
                      fields={{ commentId: comment.id, postId }}
                      label="Hide"
                      pendingLabel="Hiding…"
                      confirm="Hide it from everyone but its author? This can’t be undone from here."
                    />
                  ) : null}
                  <ModerationButton
                    action={deleteComment}
                    fields={{ commentId: comment.id, postId }}
                    label="Delete"
                    pendingLabel="Deleting…"
                    confirm="Delete this comment for everyone?"
                  />
                  {!comment.isOwn ? (
                    <ModerationButton
                      action={restrictAccount}
                      fields={{ userId: comment.authorId, postId }}
                      label="Restrict commenter"
                      pendingLabel="Restricting…"
                      confirm="Hold their future comments for you? They won’t be told."
                    />
                  ) : null}
                </ModerationGroup>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <nav aria-label="Comment pages" className="mt-12 flex gap-12">
        {cursor !== undefined || sort === null ? (
          <Link
            href={threadHref(encoded, sort ?? 'NEWEST')}
            className="nx-btn-secondary"
            prefetch={false}
          >
            {sort === null || sort === 'NEWEST'
              ? 'Newest comments'
              : 'First comments in this order'}
          </Link>
        ) : null}
        {rows !== null && nextCursor && sort !== null ? (
          <Link href={threadHref(encoded, sort, nextCursor)} className="nx-btn-secondary">
            {sort === 'NEWEST' ? 'Older comments' : 'More comments'}
          </Link>
        ) : null}
      </nav>
    </section>
  );
}

function commenter(comment: CommentView): string {
  return (
    comment.authorDisplayName ??
    (comment.authorHandle ? `@${comment.authorHandle}` : 'A deleted account')
  );
}
