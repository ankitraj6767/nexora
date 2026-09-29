package com.nexora.comments.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Which posts an account itself commented on recently. One caller: {@code recommendations}, which turns the viewer's
 * own engagement into hashtag interests for recommended posts (brief §48).
 *
 * <p>Own-account only by construction: the caller passes the session's viewer, never an id from a request, and the
 * answer is post ids alone — never a comment body. It authorizes nothing: the caller resolves hashtags through
 * {@code posts.api.PostCandidates#publicHashtagsOf}, which reads only public posts, so a comment on a friends-only
 * post never turns that post's content into a recommendation input.
 */
public interface CommentedPosts {

    /** The largest read one call makes, whatever the caller asks for. */
    int MAX_LIMIT = 200;

    /**
     * Distinct post ids {@code authorId} wrote a live comment on at or after {@code since}, most recent first. Empty
     * for a null author. Served by {@code comments_comment_author_idx (author_id, created_at DESC)}.
     */
    List<UUID> recentlyCommentedPostIds(UUID authorId, Instant since, int limit);
}
