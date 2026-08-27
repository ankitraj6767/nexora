package com.nexora.comments.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A comment as one particular viewer sees it.
 *
 * @param state      {@code PUBLISHED}, or {@code HELD}/{@code HIDDEN} when the viewer is its own author. A
 *                   viewer never sees another person's held or hidden comment at all, so this field can only
 *                   be non-published for one's own
 * @param pendingReview true when this is the viewer's own held comment. Clients must label it — an honest
 *                   "awaiting the author's approval" is the difference between this and shadow banning
 * @param canReply   whether this viewer may reply to <em>this</em> comment, which is false at max depth even
 *                   when they could otherwise comment
 * @param replies    populated for a thread read; empty on a flat list
 */
public record CommentView(
        UUID id,
        UUID postId,
        UUID authorId,
        String authorHandle,
        String authorDisplayName,
        UUID parentCommentId,
        int depth,
        String body,
        int reactionCount,
        int replyCount,
        String viewerReaction,
        String state,
        boolean pendingReview,
        boolean pinned,
        boolean canReply,
        boolean isOwn,
        boolean canModerate,
        Instant editedAt,
        Instant createdAt,
        List<CommentView> replies
) {
}
