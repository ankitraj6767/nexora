package com.nexora.feed.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Where {@code GET /feed/discover} gets its ordered candidates, when something better than the velocity window is
 * available.
 *
 * <h2>A port feed declares and does not implement</h2>
 * {@code recommendations} implements it (the recommended-posts pipeline, brief §48). The arrow therefore points
 * {@code recommendations → feed}, and {@code feed} imports nothing from {@code recommendations}: it looks the bean up
 * through an {@code ObjectProvider}, so the recommender stays at the leaf of the module graph and can be switched off
 * or removed without touching {@code feed}. With no implementation, or when it throws, Discover serves its own
 * velocity window exactly as before — logged and counted ({@code nexora.feed.discover.fallback}).
 *
 * <h2>Nothing returned here is authorized</h2>
 * The ids are candidates. {@code feed} hydrates every one through {@code posts.api.PostFeedHydration}, the full
 * privacy gate, like any other feed.
 */
public interface DiscoverCandidates {

    /**
     * One Discover page, best first.
     *
     * @param before exclusive upper bound on post creation time (the Discover cursor); null for the first page
     * @param limit  already clamped by the caller to the page-size ceiling
     * @return the page, or null when the source is switched off and has no opinion (Discover then serves its own
     *         window, and nothing is counted as a fallback). An empty {@code postIds} with a null cursor means there
     *         is genuinely nothing to recommend in the window, which is an answer rather than a failure
     */
    Selection select(NexoraPrincipal viewer, Instant before, int limit);

    /**
     * @param postIds        ordered, at most {@code limit}
     * @param nextCursor     pass as {@code before} for the next page; null when the window is exhausted
     * @param rankingVersion the formula that ordered the page, reported as the page's {@code rankingVersion}
     */
    record Selection(List<UUID> postIds, Instant nextCursor, int rankingVersion) {
        public Selection {
            postIds = postIds == null ? List.of() : List.copyOf(postIds);
        }
    }
}
