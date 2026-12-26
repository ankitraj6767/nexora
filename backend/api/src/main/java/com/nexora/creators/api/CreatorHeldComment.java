package com.nexora.creators.api;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.nexora.media.api.MediaView;

import java.time.Instant;
import java.util.UUID;

/**
 * One comment waiting for the caller's decision, on one of their own posts. {@code GET /creators/me/comments/held}.
 *
 * <p>Acting on it goes through the existing comment routes — approve ({@code POST /comments/{id}/approve}),
 * delete ({@code DELETE /comments/{id}}) — and restricting the commenter through
 * {@code POST /graph/restrictions/{authorId}}. Each re-checks that the caller wrote the post.
 *
 * @param heldReason         {@code CONTROLS}, {@code RESTRICTED} or {@code LIMITED}: why it is held. The commenter
 *                           is never told the last two
 * @param postExcerpt        the start of the post's text, so the queue says which post without opening it. Absent
 *                           for a media-only post, or when the post can no longer be read
 * @param postPageName       the page the post was published as, absent for a post by the account itself
 */
public record CreatorHeldComment(
        UUID commentId,
        UUID postId,
        UUID authorId,
        String authorHandle,
        String authorDisplayName,
        UUID parentCommentId,
        int depth,
        String body,
        String heldReason,
        Instant createdAt,
        Instant editedAt,
        String postExcerpt,
        String postPageName,
        @JsonInclude(JsonInclude.Include.NON_NULL) MediaView gif,
        @JsonInclude(JsonInclude.Include.NON_NULL) Boolean gifUnavailable
) {
    /** Never prints the body: it is user content and this can reach a log line. */
    @Override
    public String toString() {
        return "CreatorHeldComment[id=%s, post=%s, reason=%s]".formatted(commentId, postId, heldReason);
    }
}
