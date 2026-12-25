import Link from 'next/link';
import { relativeTime } from '@/lib/format';
import type { HeldReason } from '@/lib/types';
import { ModerationButton, ModerationGroup } from './ModerationButton';
import { approveComment, deleteComment, restrictAccount } from './actions';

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
  const fields = { commentId: comment.commentId, postId: comment.postId };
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

      <p className="whitespace-pre-wrap break-words text-base text-text">{comment.body}</p>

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

      <ModerationGroup className="mt-12 flex flex-wrap items-center gap-12">
        <ModerationButton
          action={approveComment}
          fields={fields}
          label="Approve"
          pendingLabel="Approving…"
          variant="primary"
        />
        <ModerationButton
          action={deleteComment}
          fields={fields}
          label="Delete"
          pendingLabel="Deleting…"
          confirm="Delete this comment for everyone?"
        />
        {comment.heldReason !== 'RESTRICTED' ? (
          <ModerationButton
            action={restrictAccount}
            fields={{ userId: comment.authorId, postId: comment.postId }}
            label="Restrict commenter"
            pendingLabel="Restricting…"
            confirm="Hold their future comments for you? They won’t be told."
          />
        ) : null}
      </ModerationGroup>
    </article>
  );
}
