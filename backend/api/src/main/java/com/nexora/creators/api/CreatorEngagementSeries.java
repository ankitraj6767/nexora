package com.nexora.creators.api;

import java.time.LocalDate;
import java.util.List;

/**
 * Engagement on the caller's own content, one point per UTC day, oldest first, with no gaps.
 *
 * <p>Counts only: the series never says who reacted, commented, shared or saw anything. Every figure is counted on
 * the day the action happened (a reaction today on a post from last year lands today), which is what makes this a
 * different question from the dashboard's totals — those sum counters of posts <em>published</em> in a window.
 *
 * @param from           first day in the series
 * @param to             last day in the series, always today (UTC)
 * @param postsCovered   how many of the caller's posts the reaction, comment and share figures cover: their most
 *                       recent live posts, up to {@code posts.api.CreatorContent.MAX_POSTS}
 * @param postsTruncated true when the caller has more live posts than that, so older posts' activity is not in the
 *                       reaction, comment and share figures. Impressions are counted per account and cover every post
 * @param totals         each figure summed over the window, so a client does not add the days up itself
 * @param days           one point per day
 */
public record CreatorEngagementSeries(
        LocalDate from,
        LocalDate to,
        int postsCovered,
        boolean postsTruncated,
        Point totals,
        List<Point> days
) {
    /**
     * One day, or the window's totals (then {@code date} is null).
     *
     * @param reactions   reactions given that day and not since removed
     * @param comments    published comments and replies written that day and still live
     * @param shares      reposts and quotes published that day and still live
     * @param impressions times the caller's posts were shown to somebody else, counted in the batch processed that
     *                    day. Zero on every day before per-day impression counting began (V1071)
     */
    public record Point(LocalDate date, long reactions, long comments, long shares, long impressions) {
    }
}
