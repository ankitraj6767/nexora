package com.nexora.posts.api;

import java.time.Instant;
import java.util.UUID;

/**
 * How a page's posts have performed.
 *
 * <p>One caller: {@code creators}, which composes a dashboard across the pages a person holds a role on. It
 * exists because that dashboard needs numbers from {@code posts_post} and nothing outside {@code posts} queries
 * {@code posts_*} ({@code MODULE_BOUNDARIES.md} rule 1).
 *
 * <h2>This port authorizes nothing</h2>
 * It answers "what are the numbers for this page" and takes no viewer. The caller must already have established
 * that its viewer may see them — {@code creators} does so through {@link com.nexora.pages.api.PageAccess}, which
 * owns the role model. Accepting a principal here would put a second, weaker copy of the page role check inside
 * {@code posts}, and the weaker copy is the one that eventually disagrees.
 *
 * <p>Safe to do so because there is no per-viewer visibility left to decide: every page post is {@code PUBLIC}
 * by construction ({@code posts_post_page_is_public}), so these totals aggregate content that is already world
 * readable. That is not true of an account's posts, which is why there is no equivalent port for a person.
 */
public interface PagePerformance {

    /**
     * Engagement totals across one page's live posts since an instant.
     *
     * <p>Always returns a value. A page that has published nothing reports zeros, because "no posts yet" and "the
     * numbers are unavailable" are different facts and a dashboard that conflated them would tell a new page its
     * insights were broken.
     *
     * @param since inclusive lower bound on the post's own creation time. Deleted posts are excluded whatever
     *              their date — a deleted post's reactions are not a page's reach
     */
    Totals totalsForPage(UUID pageId, Instant since);

    /**
     * @param posts       live posts published in the window
     * @param impressions how many times those posts were shown. Note this is the only figure here that is not a
     *                    count of deliberate actions, and it is the one to treat with the most suspicion: it is
     *                    reconciled rather than exact
     */
    record Totals(
            long posts,
            long reactions,
            long comments,
            long shares,
            long impressions
    ) {

        public static final Totals NONE = new Totals(0, 0, 0, 0, 0);

        /**
         * Reactions, comments and shares per impression.
         *
         * <p>Returns null rather than zero when there were no impressions, and the distinction is the point: zero
         * would read as "nobody engaged" when the truth is "nobody saw it", and those call for opposite responses
         * from whoever is reading the dashboard.
         */
        public Double engagementRate() {
            if (impressions <= 0) {
                return null;
            }
            return (double) (reactions + comments + shares) / (double) impressions;
        }
    }
}
