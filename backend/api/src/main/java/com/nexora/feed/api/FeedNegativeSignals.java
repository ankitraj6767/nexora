package com.nexora.feed.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;

/**
 * A viewer's own "don't show me this" signals ({@code feed_negative_signal}), for the one other surface that must
 * honour them: recommended posts.
 *
 * <p>{@code feed} owns the table and the rules — what "hidden" and "not interested" mean, and how long a
 * {@code NOT_INTERESTED} tap keeps suppressing an author — so recommendations reads them here rather than keeping a
 * second copy that could disagree. Own-account only: every method takes the session's viewer.
 */
public interface FeedNegativeSignals {

    /** Posts the viewer hid outright. */
    Set<UUID> hiddenPostIds(UUID viewerId);

    /** Authors the viewer hid from their feed. */
    Set<UUID> hiddenAuthorIds(UUID viewerId);

    /**
     * Which of {@code authorIds} the viewer marked "not interested" inside feed's decay window (90 days). One query.
     */
    Set<UUID> notInterestedAuthorsAmong(UUID viewerId, Collection<UUID> authorIds);

    /**
     * Records "not interested" in a post, from Discover. Resolved through the privacy gate first, so a post the
     * viewer cannot see is a {@code POST_NOT_FOUND} rather than a recorded signal (the endpoint is not an existence
     * oracle). Same effect as {@code POST /feed/signals/NOT_INTERESTED} with {@code feedKind = DISCOVER}.
     */
    void recordNotInterested(NexoraPrincipal viewer, UUID postId);
}
