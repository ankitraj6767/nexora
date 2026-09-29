package com.nexora.recommendations.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * Recommended posts: {@code nexora.recommendations.posts.*}.
 *
 * <p>A module-level record for the reason {@code posts.domain.PostSchedulingProperties} gives: only this module
 * reads it, so it does not belong in the platform-wide properties tree. Every value is clamped here, so a typo in
 * an environment variable cannot switch the surface off or turn a bounded read into an unbounded one.
 *
 * @param enabled      whether {@code GET /feed/discover} uses the pipeline at all. Off: Discover serves its own
 *                     velocity window exactly as before, and {@code GET /recommendations/posts} still answers.
 *                     {@code NEXORA_RECOMMENDED_POSTS_ENABLED}
 * @param lookbackDays how far back a candidate may have been posted, anchored on now: the last N days, 1–30,
 *                     default 7. {@code NEXORA_RECOMMENDED_POSTS_LOOKBACK_DAYS}
 * @param maxPerAuthor the diversity cap — posts one author may occupy on a page, 1–5, default 2.
 *                     {@code NEXORA_RECOMMENDED_POSTS_MAX_PER_AUTHOR}
 */
@ConfigurationProperties(prefix = "nexora.recommendations.posts")
public record PostRecommendationProperties(Boolean enabled, int lookbackDays, int maxPerAuthor) {

    public static final int DEFAULT_LOOKBACK_DAYS = 7;
    public static final int MAX_LOOKBACK_DAYS = 30;
    public static final int DEFAULT_MAX_PER_AUTHOR = 2;
    public static final int MAX_PER_AUTHOR_CEILING = 5;

    public PostRecommendationProperties {
        enabled = enabled == null ? Boolean.TRUE : enabled;
        lookbackDays = lookbackDays <= 0 ? DEFAULT_LOOKBACK_DAYS : Math.min(lookbackDays, MAX_LOOKBACK_DAYS);
        maxPerAuthor = maxPerAuthor <= 0 ? DEFAULT_MAX_PER_AUTHOR : Math.min(maxPerAuthor, MAX_PER_AUTHOR_CEILING);
    }

    /** Everything at its default. For tests and for a context with no configuration. */
    public static PostRecommendationProperties defaults() {
        return new PostRecommendationProperties(null, 0, 0);
    }

    public Duration lookback() {
        return Duration.ofDays(lookbackDays);
    }
}
