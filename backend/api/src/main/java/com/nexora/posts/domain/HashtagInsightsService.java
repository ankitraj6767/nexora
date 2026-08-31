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

    private final PostEntityRefRepository entities;

    public HashtagInsightsService(PostEntityRefRepository entities) {
        this.entities = entities;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Usage> hashtagAuthorCounts(Instant from, Instant to, int limit) {
        if (from == null || to == null || !to.isAfter(from)) {
            return List.of();
        }
        int bounded = Math.min(Math.max(limit, 1), MAX_LIMIT);
        List<Object[]> rows = entities.countHashtagAuthors(from, to, bounded);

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
