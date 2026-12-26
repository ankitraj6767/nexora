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
 *                   <p>Not set for a <em>silently</em> held comment (the post author restricts the viewer, or has
 *                   interaction limits that cover them): that comment reads as {@code PUBLISHED} with
 *                   {@code pendingReview = false} to its own author, because labelling it would disclose the
 *                   restriction. Only the post author, in the approval queue, sees it as held.
 * @param canReply   whether this viewer may reply to <em>this</em> comment, which is false at max depth even
 *                   when they could otherwise comment
 * @param replies    populated for a thread read; empty on a flat list
 * @param collapsed  true when the body matches one of the viewer's muted keywords. {@code body} is then null unless
 *                   the thread was read with {@code showMuted=true}, so a client that predates this field shows an
 *                   empty comment rather than the words the viewer muted. Never true for the viewer's own comment
 * @param gif        exact owned GIF projection only for an authorized, uncollapsed/revealed comment
 * @param gifUnavailable true only when an otherwise authorized, revealed GIF reference lacks a current usable rendition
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
        List<CommentView> replies,
        boolean collapsed,
        @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
        com.nexora.media.api.MediaView gif,
        @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
        Boolean gifUnavailable
) {
}
