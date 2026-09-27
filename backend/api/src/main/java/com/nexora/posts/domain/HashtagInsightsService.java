package com.nexora.posts.domain;

import com.nexora.posts.api.HashtagInsights;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * Implements {@link HashtagInsights}.
 *
 * <p>A thin adapter over one query. It exists as its own service rather than a method on {@code PostService} for two
 * reasons: {@code PostService} is already the largest class in the module and this has nothing to do with publishing,
 * and — more importantly — a separate bean keeps the dependency graph acyclic. {@code search} depends on this port,
 * and {@code PostService} depends on {@code reactions}, which is reached from paths {@code search} is also on;
 * hanging the port off the big service risked the same bean cycle that forced {@code PostFeedHydration} to be split
 * from {@code PostAccess}.
 */
@Service
public class HashtagInsightsService implements HashtagInsights {

    /** Hard ceiling on what a caller may ask for, whatever it passes. */
    private static final int MAX_LIMIT = 1_000;

    /**
     * The most reach-limited posts the exclusion considers. Far above any real number of concurrently active
     * reach limits; a bound so the {@code NOT IN} list can never grow without one.
     */
    private static final int MAX_EXCLUDED = 10_000;

    private final PostEntityRefRepository entities;
    /**
     * Posts under a reach limit do not count toward trending. Trending is a surface whose only function is to
     * carry content to people who do not follow its author, which is exactly the reach the limit takes away.
     */
    private final com.nexora.moderation.api.ReachLimits reachLimits;

    public HashtagInsightsService(PostEntityRefRepository entities,
                                  com.nexora.moderation.api.ReachLimits reachLimits) {
        this.entities = entities;
        this.reachLimits = reachLimits;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Usage> hashtagAuthorCounts(Instant from, Instant to, int limit) {
        if (from == null || to == null || !to.isAfter(from)) {
            return List.of();
        }
        int bounded = Math.min(Math.max(limit, 1), MAX_LIMIT);
        java.util.Set<java.util.UUID> excluded;
        try {
            excluded = reachLimits.activeLimited(
                    com.nexora.moderation.api.ContentSafety.ContentType.POST, MAX_EXCLUDED);
        } catch (RuntimeException e) {
            // Fail closed, like every other reach-limit read: no trending list is the safe wrong answer, and a
            // list computed without the exclusion would amplify exactly the posts a moderator limited.
            org.slf4j.LoggerFactory.getLogger(HashtagInsightsService.class)
                    .error("Reach-limit lookup failed; serving no trending hashtags this time", e);
            return List.of();
        }
        List<Object[]> rows = excluded.isEmpty()
                ? entities.countHashtagAuthors(from, to, bounded)
                : entities.countHashtagAuthorsExcluding(from, to, bounded, excluded);

        List<Usage> usage = new ArrayList<>(rows.size());
        for (Object[] row : rows) {
            if (row == null || row.length < 2 || row[0] == null || row[1] == null) {
                continue;
            }
            usage.add(new Usage(String.valueOf(row[0]), ((Number) row[1]).longValue()));
        }
        return List.copyOf(usage);
    }
}
