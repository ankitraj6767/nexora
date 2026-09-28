package com.nexora.creators.api;

import java.time.LocalDate;
import java.util.List;

/**
 * The caller's own follower movement, one point per UTC day, oldest first, with no gaps.
 *
 * @param from      first day in the series
 * @param to        last day in the series, always today (UTC)
 * @param followers the live follower count now — the same number {@code days[last].total} starts from
 * @param days      one point per day
 */
public record CreatorFollowerSeries(LocalDate from, LocalDate to, long followers, List<Point> days) {

    /**
     * @param gained follows that began that day, including ones since removed
     * @param lost   active follows that ended that day (unfollows, and follows removed by a block)
     * @param net    {@code gained - lost}
     * @param total  followers at the end of that day; null where the history needed to reconstruct it is not held
     */
    public record Point(LocalDate date, long gained, long lost, long net, Long total) {
    }
}
