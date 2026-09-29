package com.nexora.posts.domain;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Community pinned posts: {@code nexora.posts.community-pins.*}.
 *
 * <p>A module-level record for the reason {@link PostSchedulingProperties} gives.
 *
 * @param maxPerCommunity how many posts a community may have pinned at once. Three by default: pins render above
 *                        everything else on the community page, and a pinned section longer than a screen is a
 *                        second timeline nobody scrolls past. Clamped to 1–10 so a typo cannot turn pinning off or
 *                        make it meaningless
 */
@ConfigurationProperties(prefix = "nexora.posts.community-pins")
public record CommunityPinProperties(int maxPerCommunity) {

    public static final int DEFAULT_MAX = 3;
    public static final int CEILING = 10;

    public CommunityPinProperties {
        maxPerCommunity = maxPerCommunity <= 0 ? DEFAULT_MAX : Math.min(maxPerCommunity, CEILING);
    }
}
