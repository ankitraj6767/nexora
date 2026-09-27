package com.nexora.posts.api;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Ungated candidate reads, for surfaces that choose and order posts before hydrating them.
 *
 * <h2>Nothing returned here is authorized</h2>
 * A candidate is an id with the facts ranking needs, and no body, no media and no author identity beyond the
 * id. The caller must pass every id it intends to show through {@link PostFeedHydration}, which runs the full
 * privacy gate; this port exists so {@code feed} can decide <em>which</em> posts to ask about without reading
 * {@code posts_post} itself — a second reader of that table would be a second place visibility could be decided,
 * which is the one thing the privacy design cannot survive.
 */
public interface PostCandidates {

    /**
     * Published posts in any of these communities, newest first.
     *
     * @param communityIds bounded by the caller — the viewer's own memberships
     * @param before       exclusive upper bound on {@code createdAt}; null for the newest
     */
    List<Candidate> communityPosts(Collection<UUID> communityIds, Instant before, int limit);

    /**
     * Recent {@code PUBLIC} posts outside communities and pages, newest first, created in {@code [since, before)}.
     * Reposts are excluded.
     */
    List<Candidate> discoverPosts(Instant before, Instant since, int limit);

    /**
     * The hashtags on each post, lower-cased without the {@code #}. One query for the whole set; posts without a
     * hashtag are absent from the map.
     */
    Map<UUID, Set<String>> hashtagsOf(Collection<UUID> postIds);

    /**
     * Which of these posts link to a domain on the SUSPICIOUS reputation list, as recorded when the body was written.
     * One query for the whole set. A spam-penalty input for ranking; never a visibility decision.
     */
    Set<UUID> suspiciousLinkAmong(Collection<UUID> postIds);

    /**
     * @param reactionCount denormalised on the post; a few seconds stale at worst
     * @param shareCount    reposts and quotes
     */
    record Candidate(
            UUID postId,
            UUID authorId,
            Instant createdAt,
            int reactionCount,
            int commentCount,
            int shareCount
    ) {
    }
}
