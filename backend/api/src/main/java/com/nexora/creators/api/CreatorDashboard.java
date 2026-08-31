package com.nexora.creators.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * One person's creator surface: every page they hold a role on, and how those pages are doing.
 *
 * <h2>Why this is a module rather than an endpoint on {@code pages}</h2>
 * Because the question is about a <em>person</em> and the answer spans two other modules. {@code pages} can say
 * everything about one page and nothing about "how am I doing"; {@code posts} holds the engagement and knows
 * nothing about roles. A dashboard that lived in either would have to reach into the other's tables, which
 * {@code MODULE_BOUNDARIES.md} rule 1 forbids and which would put the page role model in two places.
 *
 * <p>{@code creators} therefore owns no tables at all. It composes {@link com.nexora.pages.api.PageAccess} and
 * {@link com.nexora.posts.api.PagePerformance} and adds the one thing neither can: the per-person view.
 *
 * <h2>What is deliberately absent</h2>
 * There are no audience demographics — no age bands, no locations, no gender split. Not because they are hard:
 * because inferring them requires processing personal data for profiling, which needs a lawful basis this product
 * has not established, and because the platform stores no such attributes to aggregate. A panel of plausible
 * demographic charts would be the single most convincing piece of fiction in the product.
 *
 * <p>There is also no per-post breakdown here. It is a separate request
 * ({@code GET /api/v1/creators/me/pages/&#123;pageId&#125;/posts}) because a page with ten thousand posts must not
 * make the dashboard unbounded, and because the two are read at different moments.
 *
 * @param from         start of the window, inclusive
 * @param to           end of the window, exclusive
 * @param pages        every page the caller holds a role on, newest role first. Includes drafts, because a draft
 *                     page is exactly the one its owner needs to find in order to publish it
 * @param totals       the same figures summed across every page above. Present so a client does not add them up
 *                     itself and reach a different number by rounding the rate
 * @param totalFollowers followers across all pages. A sum, not a reach figure: somebody who follows three of these
 *                     pages is counted three times, and it is named as a total rather than an audience for that
 *                     reason
 */
public record CreatorDashboard(
        Instant from,
        Instant to,
        List<PageLine> pages,
        Performance totals,
        long totalFollowers
) {

    /**
     * One page on the dashboard.
     *
     * @param role       the caller's own role on this page: {@code ADMIN}, {@code EDITOR} or {@code ANALYST}
     * @param canPublish whether this caller may post as this page <em>right now</em> — role and state together, so
     *                   a client never draws a composer that would be refused. False for an {@code ANALYST}, and
     *                   false for an admin whose page is still a draft
     * @param state      the page's publication state, so a client can explain why {@code canPublish} is false
     */
    public record PageLine(
            UUID pageId,
            String slug,
            String name,
            String category,
            String state,
            boolean verified,
            int followerCount,
            String role,
            boolean canPublish,
            Performance performance
    ) {
    }

    /**
     * Engagement over the window.
     *
     * @param engagementRate reactions, comments and shares per impression — <b>null</b> when there were no
     *                       impressions at all. Null rather than zero because "nobody engaged" and "nobody saw it"
     *                       are different problems with opposite responses, and a zero would report the first when
     *                       the truth is the second
     * @param impressions    the only figure here that is not a count of deliberate actions, and the least exact:
     *                       it is reconciled rather than counted
     */
    public record Performance(
            long posts,
            long reactions,
            long comments,
            long shares,
            long impressions,
            Double engagementRate
    ) {

        public static Performance of(com.nexora.posts.api.PagePerformance.Totals totals) {
            return new Performance(totals.posts(), totals.reactions(), totals.comments(),
                    totals.shares(), totals.impressions(), totals.engagementRate());
        }
    }
}
