package com.nexora.feed.domain;

/**
 * Which weight set ranked a home page.
 *
 * <p>Stored by name in {@code feed_experiment_daily.variant}, so renaming a constant is a data migration.
 */
public enum RankingVariant {
    /** The shipped {@code nexora.feed.weights}. Also every fallback. */
    CONTROL,
    /** {@code nexora.feed.personalisation.treatment}: relationship and interest boosted. */
    TREATMENT
}
