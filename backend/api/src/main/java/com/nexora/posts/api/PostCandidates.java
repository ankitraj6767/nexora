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

    /** Same current communities and published candidates, after an exact timestamp+UUID tuple. */
    List<Candidate> communityPostsKeyset(Collection<UUID> communityIds, Instant before, UUID beforeId, int limit);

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

    // ------------------------------------------------------------------ recommended posts (brief §48)
    //
    // The four reads behind recommendations' POSTS domain. Every one selects only published, non-deleted,
    // non-archived {@code PUBLIC} originals (no reposts) created in {@code [since, before)}, newest first, and each
    // is bounded by the implementation's ceiling whatever the caller asks for. {@code PUBLIC} is in the query as
    // well as at the hydration gate, so a friends-only post can never become a recommendation candidate — the
    // recommender only ever sees public content, which is the "never train on private content" rule enforced where
    // the rows are read rather than trusted to the caller.

    /**
     * Public posts by any of these authors, outside communities, pages and events.
     *
     * @param authorIds bounded by the caller (second-degree follows)
     */
    List<Candidate> publicPostsByAuthors(Collection<UUID> authorIds, Instant before, Instant since, int limit);

    /**
     * Public posts carrying any of these hashtags, outside communities, pages and events.
     *
     * @param tags lower-cased, without {@code #}; bounded by the caller
     */
    List<Candidate> publicPostsWithHashtags(Collection<String> tags, Instant before, Instant since, int limit);

    /**
     * Public posts in any of these communities. The container rule still applies at hydration.
     *
     * @param communityIds the viewer's own active memberships, bounded by the caller
     */
    List<Candidate> publicCommunityPosts(Collection<UUID> communityIds, Instant before, Instant since, int limit);

    /**
     * The hashtags on those of {@code postIds} that are published, live and {@code PUBLIC}. For interest signals
     * derived from a viewer's own reactions and comments: a tag on a friends-only post they reacted to is private
     * content and never becomes an input.
     */
    Map<UUID, Set<String>> publicHashtagsOf(Collection<UUID> postIds);

    /**
     * @param reactionCount denormalised on the post; a few seconds stale at worst
     * @param shareCount    reposts and quotes
     * @param language      the post's {@code language} as its author's client sent it (a BCP-47 tag such as
     *                      {@code hi-IN}), or null when none was sent. Discover's reading-language preference
     */
    record Candidate(
            UUID postId,
            UUID authorId,
            Instant createdAt,
            int reactionCount,
            int commentCount,
            int shareCount,
            String language
    ) {
        /** A candidate with no language, for callers that do not rank on it. */
        public Candidate(UUID postId, UUID authorId, Instant createdAt, int reactionCount, int commentCount,
                         int shareCount) {
            this(postId, authorId, createdAt, reactionCount, commentCount, shareCount, null);
        }
    }
}
