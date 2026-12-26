'use client';
import { useState } from 'react';
import { CommentGifPreview } from '@/components/CommentGifPreview';
import { liveGifExpiry, type CommentGifPreview as Gif } from '@/lib/comment-gif-preview';
import type { HeldReason } from '@/lib/types';
import { ModerationButton, ModerationGroup } from './ModerationButton';
import { approveComment, deleteComment, restrictAccount } from './actions';

export function HeldCommentReview({
  commentId,
  postId,
  authorId,
  heldReason,
  bodyPresent,
  gif,
}: {
  commentId: string;
  postId: string;
  authorId: string;
  heldReason?: HeldReason;
  bodyPresent: boolean;
  gif?: Gif;
}) {
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const current = gif?.status === 'available' && loadedUrl === gif.url;
  const canApprove = gif ? current : bodyPresent;
  const fields = { commentId, postId };
  return (
    <>
      {gif ? (
        <CommentGifPreview gif={gif} onReady={setLoadedUrl} />
      ) : !bodyPresent ? (
        <p role="alert" className="mt-8 text-sm text-text-muted">
          The comment content could not be confirmed.
        </p>
      ) : null}
      {!canApprove ? (
        <div className="mt-8 space-y-4">
          <p className="text-xs text-text-muted">
            Approval requires a reviewable comment. Refresh to check its current content.
          </p>
          <button
            type="button"
            className="nx-btn-secondary text-xs"
            onClick={() => window.location.reload()}
          >
            Refresh comment
          </button>
        </div>
      ) : null}
      <ModerationGroup className="mt-12 flex flex-wrap items-center gap-12">
        {canApprove ? (
          <ModerationButton
            action={
              gif
                ? async (previous, data) => {
                    if (
                      gif.status !== 'available' ||
                      loadedUrl !== gif.url ||
                      !liveGifExpiry(gif.expiresAt)
                    )
                      return {
                        error:
                          'The GIF preview is no longer current. Refresh this comment before approving it.',
                      };
                    return approveComment(previous, data);
                  }
                : approveComment
            }
            fields={fields}
            label="Approve"
            pendingLabel="Approving…"
            variant="primary"
          />
        ) : null}
        <ModerationButton
          action={deleteComment}
          fields={fields}
          label="Delete"
          pendingLabel="Deleting…"
          confirm="Delete this comment for everyone?"
        />
        {heldReason !== 'RESTRICTED' ? (
          <ModerationButton
            action={restrictAccount}
            fields={{ userId: authorId, postId }}
            label="Restrict commenter"
            pendingLabel="Restricting…"
            confirm="Hold their future comments for you? They won’t be told."
          />
        ) : null}
      </ModerationGroup>
    </>
  );
}
