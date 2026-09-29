package com.nexora.recommendations.domain;

import com.nexora.feed.api.DiscoverCandidates;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;

/**
 * Recommended posts as Discover's candidate source ({@code feed.api.DiscoverCandidates}).
 *
 * <h2>Its own read-only transaction, deliberately</h2>
 * {@code FeedService.read} runs in a read-only transaction and falls back to the velocity window when this throws.
 * Joined to that transaction, any failure inside the pipeline would mark it rollback-only, and the fallback page
 * would then fail at commit — the fallback would exist on paper only. {@code REQUIRES_NEW} confines a failure to
 * this transaction. It costs a second pooled connection for the length of the pipeline's reads, and it writes
 * nothing: impressions for Discover are the feed's own seen markers, reported by the client.
 *
 * <p>When {@code nexora.recommendations.posts.enabled} is off this answers null — "no opinion" — and Discover
 * serves its own window without logging or counting a fallback, because nothing failed.
 */
@Component
public class RecommendedDiscoverCandidates implements DiscoverCandidates {

    private final PostCandidateGenerator generator;

    public RecommendedDiscoverCandidates(PostCandidateGenerator generator) {
        this.generator = generator;
    }

    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW, readOnly = true)
    public Selection select(NexoraPrincipal viewer, Instant before, int limit) {
        if (!generator.enabled()) {
            return null;
        }
        PostCandidateGenerator.Result result = generator.page(viewer, before, limit);
        return new Selection(result.postIds(), result.nextCursor(), PostRecommendationRanker.VERSION);
    }
}
