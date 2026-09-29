package com.nexora.platform.metrics;

import java.time.Instant;
import java.util.Set;

/**
 * One module's contribution to the platform's daily volume counts: how many of a thing were created in a window.
 *
 * <h2>Why a participant list in platform, not a port per module</h2>
 * {@code analytics.domain.DailyMetricsWorker} needs posts, comments, short videos, messages, follows, friendships,
 * reports and moderation decisions per day. Reading those tables itself is exactly what {@code MODULE_BOUNDARIES.md}
 * rule 1 forbids, and depending on six modules' {@code api} packages would give {@code analytics} six new edges for
 * one integer each. So each owning module implements this for its own tables, and the worker discovers the
 * implementations — the same shape {@code AccountErasure} uses, for the same reason.
 *
 * <h2>Counts only, never content</h2>
 * An implementation returns a {@code count(*)} and nothing else: no ids, no authors, no bodies. For
 * {@link Measure#MESSAGES} that is the whole privacy argument — the rollup learns how many messages were sent on a
 * day and cannot learn anything about any of them.
 *
 * <h2>What a count means</h2>
 * Rows created in {@code [from, to)} that still exist when the count is taken. A soft-deleted row still counts (it
 * was created that day); a row hard-deleted by account erasure does not. The worker recomputes a trailing window, so
 * a day's figure settles once it leaves that window.
 */
public interface DailyVolumeSource {

    /** The volumes the platform counts. Closed, so a new measure is a reviewed change here. */
    enum Measure {
        /** Posts of every kind except {@code SHORT_VIDEO}, which is counted separately. */
        POSTS,
        COMMENTS,
        SHORT_VIDEOS,
        /** Messages people sent; {@code SYSTEM} messages excluded. */
        MESSAGES,
        REPORTS,
        MODERATION_DECISIONS,
        /** New accepted follow edges, including ones later removed where the removal was recorded. */
        FOLLOWS,
        FRIENDSHIPS
    }

    /** The measures this module owns. Each measure must have exactly one source. */
    Set<Measure> measures();

    /**
     * How many rows of {@code measure} were created in {@code [from, to)}.
     *
     * @throws IllegalArgumentException for a measure not in {@link #measures()}
     */
    long count(Measure measure, Instant from, Instant to);
}
