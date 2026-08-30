package com.nexora.shortvideo.api;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may ask about short videos.
 *
 * <p>Two callers: {@code recommendations} needs a candidate set and its authors, and {@code creators} needs
 * per-video aggregates for a creator's own dashboard. Neither needs the media, the caption or the watch rows.
 *
 * <p>Nothing outside {@code shortvideo} queries {@code shortvideo_*} ({@code MODULE_BOUNDARIES.md} rule 1).
 */
public interface ShortVideoAccess {

    /** A video's bare facts. Empty when absent or deleted. */
    Optional<Summary> summary(UUID itemId);

    /** Batch form. Ids that do not resolve are absent from the map, never present with nulls. */
    Map<UUID, Summary> summaries(Collection<UUID> itemIds);

    /**
     * Recent public videos, as a recommendation candidate set.
     *
     * <p>Ungated deliberately, and safely, for the same reason {@code PostAccess.searchSnapshot} is: the caller
     * is a candidate generator, not a viewer. Nothing reaches a person from this list until the caller has run
     * the real gate over it. Gating here would mean gating on behalf of "the recommender", which is not an
     * account and has no relationships — so every non-public video would be permanently uncandidatable.
     *
     * <p>Restricted to {@code PUBLIC} audience even so, because a recommendation is a suggestion to somebody
     * with no existing relationship to the author, and a followers-only video has by definition not been offered
     * to strangers. That is a narrowing the generator could not safely add later.
     *
     * @param excludeAuthorIds authors to leave out — blocks and mutes the caller has already resolved
     */
    List<Candidate> recentPublicCandidates(java.time.Instant since, Collection<UUID> excludeAuthorIds,
                                           int limit);

    /**
     * Per-author aggregates over a window, for a creator's own dashboard.
     *
     * <p>Aggregates only. There is no method here that returns who watched a video, and there will not be: the
     * closest the product goes is a count, because a watch list on a public video is a surveillance surface with
     * no product need behind it.
     */
    AuthorTotals totalsForAuthor(UUID authorId, java.time.Instant since);

    /** @param audience as a name, so this port does not export the enum */
    record Summary(
            UUID itemId,
            UUID postId,
            UUID authorId,
            String audience,
            int durationMs,
            long viewCount,
            java.time.Instant createdAt
    ) {
    }

    /** @param recentEngagement reactions + comments on the companion post, as a coarse prior */
    record Candidate(UUID itemId, UUID authorId, java.time.Instant createdAt, long viewCount) {
    }

    /**
     * @param completionRate completions ÷ starts over the window, or 0 when there were no starts. Computed here
     *                       rather than by the caller so every surface reports the same definition
     */
    record AuthorTotals(
            long videos,
            long views,
            long completions,
            long replays,
            double completionRate
    ) {
        public static final AuthorTotals ZERO = new AuthorTotals(0, 0, 0, 0, 0d);
    }
}
