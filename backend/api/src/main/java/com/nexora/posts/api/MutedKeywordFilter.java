package com.nexora.posts.api;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;

/**
 * Which posts a viewer has muted by keyword. The port the feed consumes to drop or collapse them.
 *
 * <p>Matching is the one rule in {@code socialgraph.api.MutedKeywordMatcher} — whole word, case- and
 * accent-insensitive, hashtags included — over the post's body, which is where its hashtags and mentions live. The
 * viewer's {@code ALL} and {@code FEED} keyword mutes apply; {@code NOTIFICATIONS}-only ones do not.
 *
 * <p>A keyword mute is not a visibility decision. It shapes what one viewer is shown and never changes whether they
 * <em>may</em> see a post, so call this after the privacy gate, on the page that gate has already cleared, and never
 * in place of it.
 *
 * <h2>Cost</h2>
 * One read for the viewer's keywords (none at all happen after it when the viewer has no mutes), one projection read
 * of {@code (id, body)} for the page, then a linear scan per body. {@link #MAX_POSTS_PER_CALL} bounds the page.
 */
public interface MutedKeywordFilter {

    /** Larger than any feed page; a caller with more should call per page. */
    int MAX_POSTS_PER_CALL = 200;

    /**
     * The subset of {@code postIds} whose text matches one of {@code viewerId}'s active content-surface keyword
     * mutes. Empty for an anonymous viewer, for a viewer with no mutes, and for ids that are unknown or deleted.
     * Ids beyond {@link #MAX_POSTS_PER_CALL} are not examined. A viewer's own posts are never reported.
     */
    Set<UUID> mutedAmong(UUID viewerId, Collection<UUID> postIds);
}
