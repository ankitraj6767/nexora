import Link from 'next/link';
import { relativeTime } from '@/lib/format';
import type { HeldReason } from '@/lib/types';
import type { CommentGifPreview } from '@/lib/comment-gif-preview';
import { HeldCommentReview } from './HeldCommentReview';

/** What the post author is told about why a comment is waiting. The commenter never sees these words. */
export const HELD_REASON_LABEL: Record<HeldReason, string> = {
  CONTROLS: 'Your comment settings',
  RESTRICTED: 'You restricted this account',
  LIMITED: 'Your interaction limits',
};

/**
 * One held comment, with the three decisions a post author can make on it: approve (it appears and is counted),
 * delete (it is gone), or restrict the commenter (their future comments on your posts wait for you, silently).
 *
 * Shared by the cross-post queue and a single post's management page. Server component; only the buttons are
 * interactive.
 */
export function HeldCommentCard({
  comment,
  showPost = true,
}: {
  comment: {
    commentId: string;
    postId: string;
    authorId: string;
    authorHandle?: string;
    authorDisplayName?: string;
    body?: string;
    gifPreview?: CommentGifPreview;
    heldReason?: HeldReason;
    createdAt: string;
    parentCommentId?: string;
    postExcerpt?: string;
    postPageName?: string;
  };
  showPost?: boolean;
}) {
  const who =
    comment.authorDisplayName ??
    (comment.authorHandle ? `@${comment.authorHandle}` : 'A deleted account');
  return (
    <article className="nx-card p-16" aria-label={`Held comment from ${who}`}>
      <div className="mb-8 flex flex-wrap items-center gap-8 text-xs text-text-subtle">
        <span className="font-medium text-text">{who}</span>
        {comment.authorHandle && comment.authorDisplayName ? (
          <span>@{comment.authorHandle}</span>
        ) : null}
        <span aria-hidden>·</span>
        <time dateTime={comment.createdAt}>{relativeTime(comment.createdAt)}</time>
        {comment.parentCommentId ? (
          <>
            <span aria-hidden>·</span>
            <span>reply</span>
          </>
        ) : null}
        {comment.heldReason ? (
          <span className="nx-pill-warning ml-auto">
            Held: {HELD_REASON_LABEL[comment.heldReason] ?? comment.heldReason}
          </span>
        ) : null}
      </div>

      {comment.body?.trim() ? (
        <p className="whitespace-pre-wrap break-words text-base text-text">{comment.body}</p>
      ) : null}

      {showPost ? (
        <p className="mt-8 text-xs text-text-muted">
          On{' '}
          <Link
            href={`/content/${encodeURIComponent(comment.postId)}`}
            className="nx-focusable rounded-sm underline"
          >
            {comment.postPageName ? `${comment.postPageName}’s post` : 'your post'}
          </Link>
          {comment.postExcerpt ? `: “${comment.postExcerpt}”` : null}
        </p>
      ) : null}

      <HeldCommentReview
        commentId={comment.commentId}
        postId={comment.postId}
        authorId={comment.authorId}
        heldReason={comment.heldReason}
        bodyPresent={Boolean(comment.body?.trim())}
        gif={comment.gifPreview}
      />
    </article>
  );
}
