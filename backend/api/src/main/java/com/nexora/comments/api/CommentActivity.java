package com.nexora.comments.api;

import com.nexora.media.api.MediaView;
import com.nexora.platform.security.NexoraPrincipal;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Comments on a set of posts, read for those posts' author: how many arrived per day, and which are held for review.
 *
 * <p>One caller: {@code creators}, for the engagement chart and the cross-post held queue in Creator Studio. The
 * per-post queue ({@code GET /posts/{id}/comments/held}) already exists; a creator with two hundred posts cannot
 * open two hundred queues to find the three comments waiting for them.
 *
 * <h2>This port authorizes nothing</h2>
 * The caller passes the post ids and must already know they are posts its viewer <em>authored</em> — the same fact
 * {@code CommentService.requirePostAuthor} checks for every per-post moderation route. {@code creators} obtains them
 * from {@code posts.api.CreatorContent} for the session's own account, so there is no id from a request to
 * substitute. Acting on an entry (approve, delete, pin, hide) still goes through the comment routes, which
 * re-check authorship on every call.
 */
public interface CommentActivity {

    /** The largest held page one call returns. */
    int MAX_HELD_PAGE = 50;

    /**
     * Published, live comments (replies included) written on each UTC day in {@code [from, to]} on {@code postIds}.
     * Days with none are absent. Held and hidden comments are not engagement anybody else saw, so they are excluded.
     */
    Map<LocalDate, Long> publishedDailyOnPosts(Collection<UUID> postIds, LocalDate from, LocalDate to);

    /**
     * Held, live comments on {@code postIds}, oldest first — a queue is work, and whoever has waited longest should
     * be decided first — keyset-paged on {@code (createdAt, commentId)}.
     *
     * @param afterCreatedAt exclusive keyset position, or null for the first page (with {@code afterId})
     * @param limit          clamped to {@code 1..}{@link #MAX_HELD_PAGE}
     */
    List<HeldComment> heldOnPosts(Collection<UUID> postIds, Instant afterCreatedAt, UUID afterId, int limit);

    /**
     * GIF projection for actual held rows in the caller's bounded page. Unlike the text activity port,
     * this method rechecks current actor, live post authorship, held state and content labels before minting.
     * No entry for a non-authorized or text-only row; an authorized missing GIF is explicitly unavailable.
     */
    Map<UUID, HeldGif> gifsForOwnHeld(NexoraPrincipal actor, List<HeldComment> page);

    record HeldGif(MediaView gif, Boolean gifUnavailable) { }

    /**
     * One comment waiting for the post author's decision.
     *
     * @param heldReason {@code CONTROLS} (the author's hold-for-review or keyword controls), {@code RESTRICTED} (the
     *                   author restricted the commenter) or {@code LIMITED} (the author's interaction limits cover
     *                   the commenter). Shown to the post author only — the commenter is never told the last two,
     *                   which is why they are silent holds
     * @param authorHandle absent when the commenter's account is gone
     */
    record HeldComment(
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
            Instant editedAt
    ) {
        /** Never prints the body: it is user content and this can reach a log line. */
        @Override
        public String toString() {
            return "HeldComment[id=%s, post=%s, reason=%s]".formatted(commentId, postId, heldReason);
        }
    }
}
