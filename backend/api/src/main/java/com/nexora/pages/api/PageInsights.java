package com.nexora.pages.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A page's own audience numbers, for its role holders.
 *
 * <h2>What is here, and what is deliberately not</h2>
 * Follower growth, and nothing else. Three absences, each named rather than reported as a zero:
 *
 * <ul>
 *   <li><b>No unfollow count.</b> Unfollowing deletes the {@code pages_follower} row, so a loss leaves no trace
 *       the schema can count. Reporting {@code 0} would be a measurement that is always wrong; the honest answer
 *       is that {@link #netGrowthOnly} is true and a client must label the series as gross additions. Measuring
 *       churn needs an append-only follow-event log, which is a migration and a retention decision rather than a
 *       query.</li>
 *   <li><b>No post performance.</b> Publishing <em>as</em> a page is not built — {@code posts_post.author_page_id}
 *       exists in the schema and nothing writes it — so a page has no posts of its own to report on. Returning
 *       zeros would present a missing feature as an unpopular page.</li>
 *   <li><b>No audience demographics.</b> Brief §25 permits them "where legally permitted". An age or location
 *       breakdown of an audience is derived from data the followers gave for a different purpose, and offering it
 *       needs a lawful basis this product has not established ({@code PRIVACY_MODEL.md} legal review item 9). The
 *       absence is the control — there is no filter to forget to apply.</li>
 * </ul>
 *
 * @param followerCount   current total, from the denormalised counter
 * @param followersGained new followers inside the window. Gross, not net — see above
 * @param netGrowthOnly   always true today. Present on the wire so a client can label the chart honestly rather
 *                        than hardcoding the caveat, and so that turning churn measurement on later is a value
 *                        change rather than a client release
 * @param series          daily gross additions across the window, oldest first, so a client draws a line without
 *                        asking for each day
 */
public record PageInsights(
        UUID pageId,
        Instant from,
        Instant to,
        int followerCount,
        int followersGained,
        boolean netGrowthOnly,
        List<DailyPoint> series
) {

    public PageInsights {
        series = series == null ? List.of() : List.copyOf(series);
    }

    /**
     * @param date an ISO-8601 date, not an instant: a daily series is a calendar thing and a client renders it as
     *             one. Computed in the page's viewer's timezone would be nicer and is not offered, because two
     *             admins in different timezones would then see different charts for the same page — so the series
     *             is UTC and says so
     */
    public record DailyPoint(String date, int gained) {
    }

    public static PageInsights empty(UUID pageId, Instant from, Instant to, int followerCount) {
        return new PageInsights(pageId, from, to, followerCount, 0, true, List.of());
    }
}
