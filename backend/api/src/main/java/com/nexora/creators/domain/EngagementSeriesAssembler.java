package com.nexora.creators.domain;

import com.nexora.creators.api.CreatorEngagementSeries;
import com.nexora.creators.api.CreatorEngagementSeries.Point;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Buckets four sparse per-day maps into one dense series: a point for every UTC day in {@code [from, to]}, oldest
 * first, zero where a source had nothing. Pure, so the gap filling and the totals are tested without a database.
 *
 * <p>Gaps are filled in Java rather than with {@code generate_series}, the same choice
 * {@code socialgraph.FollowerGrowthService} made: the window is at most ninety days, and the four sources come from
 * four modules that cannot share one SQL statement anyway. A day present in a source but outside the window is
 * ignored rather than trusted, so a store that over-reads cannot widen the chart.
 */
public final class EngagementSeriesAssembler {

    private EngagementSeriesAssembler() {
    }

    public static CreatorEngagementSeries assemble(LocalDate from, LocalDate to, int postsCovered,
                                                   boolean postsTruncated,
                                                   Map<LocalDate, Long> reactions,
                                                   Map<LocalDate, Long> comments,
                                                   Map<LocalDate, Long> shares,
                                                   Map<LocalDate, Long> impressions) {
        if (to.isBefore(from)) {
            throw new IllegalArgumentException("to is before from");
        }
        List<Point> days = new ArrayList<>();
        long totalReactions = 0;
        long totalComments = 0;
        long totalShares = 0;
        long totalImpressions = 0;
        for (LocalDate day = from; !day.isAfter(to); day = day.plusDays(1)) {
            long r = valueOn(reactions, day);
            long c = valueOn(comments, day);
            long s = valueOn(shares, day);
            long i = valueOn(impressions, day);
            days.add(new Point(day, r, c, s, i));
            totalReactions += r;
            totalComments += c;
            totalShares += s;
            totalImpressions += i;
        }
        return new CreatorEngagementSeries(from, to, postsCovered, postsTruncated,
                new Point(null, totalReactions, totalComments, totalShares, totalImpressions),
                List.copyOf(days));
    }

    /** A count for one day; absent and negative (which no store should produce) both read as zero. */
    private static long valueOn(Map<LocalDate, Long> source, LocalDate day) {
        if (source == null) {
            return 0;
        }
        Long value = source.get(day);
        return value == null ? 0 : Math.max(0, value);
    }
}
