package com.nexora.posts.infrastructure;

/**
 * Reposts and quotes of one post, as the database counts them. A JPQL constructor-expression target, boxed for the
 * reason {@link PageEngagementRow} gives.
 */
public record ShareBreakdownRow(Long reposts, Long quotes) {

    public long repostsOrZero() {
        return reposts == null ? 0L : reposts;
    }

    public long quotesOrZero() {
        return quotes == null ? 0L : quotes;
    }
}
