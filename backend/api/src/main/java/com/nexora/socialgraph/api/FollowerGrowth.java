package com.nexora.socialgraph.api;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * Day-by-day follower movement for one account. Aggregate counts only: nothing here names who followed or unfollowed.
 *
 * <p>The caller decides whose series may be read; {@code creators} serves it for the caller's own account only.
 */
public interface FollowerGrowth {

    /** The widest window served, so one read cannot scan an account's whole history. */
    int MAX_DAYS = 90;

    /**
     * One entry per UTC day from {@code today - days + 1} through today, oldest first, with no gaps.
     *
     * @param days clamped to {@code 1..}{@link #MAX_DAYS}
     */
    List<Day> dailySeries(UUID userId, int days);

    /**
     * @param gained follows that began that day — surviving edges by {@code created_at}, plus edges begun that day and
     *               since removed
     * @param lost   active follows removed that day (unfollow, or the cascade of a block)
     * @param net    {@code gained - lost}
     * @param total  followers at the end of that day, reconstructed backwards from today's live count by the nets.
     *               Null when the reconstruction goes negative, which means history this series cannot see (removals
     *               by account erasure, or before the counter existed) and a number would be invented
     */
    record Day(LocalDate date, long gained, long lost, long net, Long total) {
    }
}
