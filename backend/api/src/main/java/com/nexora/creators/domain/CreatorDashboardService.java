package com.nexora.creators.domain;

import com.nexora.creators.api.CreatorDashboard;
import com.nexora.pages.api.PageAccess;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PagePerformance;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Composes a creator's dashboard from the pages they hold a role on and how those pages' posts have performed.
 *
 * <h2>This module owns no tables</h2>
 * Every figure here comes from {@link PageAccess} or {@link PagePerformance}. That is the point: the dashboard is a
 * join across two modules' answers, and doing the join in a third module is what keeps either from reaching into
 * the other's schema slice.
 *
 * <h2>Authorization is the page role, not the permission</h2>
 * {@code analytics:creator-insights:read:own} gets the caller through the door — it says this <em>kind</em> of
 * account may ask for creator insights at all, and it is granted to {@code CREATOR} and {@code BUSINESS}. It says
 * nothing about <em>which</em> pages, exactly like every other container-scoped permission in this product.
 *
 * <p>Which pages is decided here, and it is decided by construction rather than by a check: the only pages that
 * appear are the ones {@link PageAccess#pagesAdministeredBy} returns for this caller, which are the pages they hold
 * a role on. There is no page id in the request for the dashboard, so there is nothing to tamper with. The
 * per-page endpoint does take an id, and that one is gated — see {@link #forPage}.
 */
@Service
public class CreatorDashboardService {

    private static final Logger log = LoggerFactory.getLogger(CreatorDashboardService.class);

    /** Default window. Matches {@code PageInsights}, so the two screens agree about "recently". */
    static final int DEFAULT_WINDOW_DAYS = 28;

    /** Same ceiling as {@code PageInsightsService}, for the same reason: a chart, not an archive. */
    static final int MAX_WINDOW_DAYS = 90;

    /**
     * How many pages one dashboard renders.
     *
     * <p>Bounded because the composition below costs one aggregate query per page, so an unbounded page count
     * would be an unbounded request. Twenty-five rather than the port's own hundred: a person with more pages than
     * this is running an agency, and the honest answer for them is a paged list rather than a slower dashboard.
     * They keep every page — nothing is hidden — it is the dashboard that stops summing at some point, and the
     * response says so.
     */
    static final int MAX_PAGES = 25;

    private final PageAccess pages;
    private final PagePerformance performance;
    private final Clock clock;

    public CreatorDashboardService(PageAccess pages, PagePerformance performance, Clock clock) {
        this.pages = pages;
        this.performance = performance;
        this.clock = clock;
    }

    /**
     * The caller's own dashboard.
     *
     * @param days window length, clamped to {@code 1..}{@link #MAX_WINDOW_DAYS}. Clamped rather than refused, the
     *             same way {@code PageInsightsService} clamps: a client asking for a year is asking a reasonable
     *             question badly, and a 400 teaches nothing a shorter window does not
     */
    @Transactional(readOnly = true)
    public CreatorDashboard forCaller(NexoraPrincipal actor, Integer days) {
        int window = days == null || days <= 0
                ? DEFAULT_WINDOW_DAYS
                : Math.min(days, MAX_WINDOW_DAYS);

        // UTC day boundaries, so two admins in different timezones see the same window for the same page. Same
        // convention PageInsights documents, and the two screens are read side by side.
        Instant now = clock.instant();
        LocalDate today = LocalDate.ofInstant(now, ZoneOffset.UTC);
        Instant from = today.minusDays(window - 1L).atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant to = today.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();

        List<PageAccess.Summary> administered = pages.pagesAdministeredBy(actor.userId(), MAX_PAGES);
        if (administered.isEmpty()) {
            // Not an error and not an empty-ish object: a person who holds no page role has a real, correct
            // dashboard with nothing on it, and the client renders "create a page" rather than a failure.
            return new CreatorDashboard(from, to, List.of(), CreatorDashboard.Performance.of(
                    PagePerformance.Totals.NONE), 0L);
        }

        Map<UUID, PageRole> roles = pages.rolesOf(actor.userId());

        List<CreatorDashboard.PageLine> lines = new ArrayList<>(administered.size());
        long posts = 0;
        long reactions = 0;
        long comments = 0;
        long shares = 0;
        long impressions = 0;
        long followers = 0;

        for (PageAccess.Summary page : administered) {
            PageRole role = roles.get(page.pageId());
            if (role == null) {
                /*
                 * The two reads above are not one transaction's worth of the same fact, and a role removed between
                 * them lands here. Skipped rather than defaulted: guessing a role would show somebody a page they
                 * have just been removed from, and the numbers on it.
                 */
                log.debug("Page {} appeared for {} with no role; a role was removed mid-read", page.pageId(),
                        actor.userId());
                continue;
            }

            PagePerformance.Totals totals = performance.totalsForPage(page.pageId(), from);

            posts += totals.posts();
            reactions += totals.reactions();
            comments += totals.comments();
            shares += totals.shares();
            impressions += totals.impressions();
            followers += page.followerCount();

            lines.add(new CreatorDashboard.PageLine(
                    page.pageId(),
                    page.slug(),
                    page.name(),
                    page.category(),
                    page.state(),
                    page.verified(),
                    page.followerCount(),
                    role.name(),
                    // Role and state together, so a client never draws a composer that would be refused. This is
                    // the same conjunction PageAuthority.Resolved.canPublish applies and PageAccess.publishAs
                    // enforces; computed from the two values the port already returned rather than by asking a
                    // third time, because a dashboard row is not an authorization decision — the publish attempt
                    // is, and it re-checks.
                    role.canPublish() && PageState.valueOf(page.state()).acceptsContent(),
                    CreatorDashboard.Performance.of(totals)));
        }

        // Summed from the same Totals the rows carry, then rated once. Rating each page and averaging the rates
        // would weight a page with four impressions equally with one that had four million.
        PagePerformance.Totals combined =
                new PagePerformance.Totals(posts, reactions, comments, shares, impressions);

        log.debug("Creator dashboard for {}: {} page(s), {} post(s) in {} day(s)",
                actor.userId(), lines.size(), posts, window);

        return new CreatorDashboard(from, to, List.copyOf(lines),
                CreatorDashboard.Performance.of(combined), followers);
    }

    /**
     * One page's performance, for a caller who holds a role on it.
     *
     * <p>Gated, unlike {@link #forCaller}, because this one takes a page id from the request. The gate is
     * {@link PageAccess#rolesOf} rather than a new port method: holding any role is enough to read insights
     * ({@link PageRole#canReadInsights}), which is what {@code ANALYST} exists for.
     *
     * <p>Refuses with {@code PAGE_NOT_FOUND} rather than {@code FORBIDDEN}, and for a caller with no role that is
     * the correct answer whether or not the page exists — this endpoint is about pages the caller has, so one they
     * do not have is one this surface does not know about. It also keeps a draft page secret, which is the rule
     * {@code pages} applies everywhere.
     */
    @Transactional(readOnly = true)
    public CreatorDashboard.PageLine forPage(NexoraPrincipal actor, UUID pageId, Integer days) {
        PageRole role = pages.rolesOf(actor.userId()).get(pageId);
        if (role == null) {
            throw com.nexora.platform.error.NexoraException.notFound(
                    com.nexora.platform.error.ErrorCode.PAGE_NOT_FOUND);
        }
        PageAccess.Summary page = pages.pagesAdministeredBy(actor.userId(), MAX_PAGES).stream()
                .filter(candidate -> candidate.pageId().equals(pageId))
                .findFirst()
                .orElseThrow(() -> com.nexora.platform.error.NexoraException.notFound(
                        com.nexora.platform.error.ErrorCode.PAGE_NOT_FOUND));

        int window = days == null || days <= 0
                ? DEFAULT_WINDOW_DAYS
                : Math.min(days, MAX_WINDOW_DAYS);
        Instant from = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC)
                .minusDays(window - 1L)
                .atStartOfDay(ZoneOffset.UTC)
                .toInstant();

        PagePerformance.Totals totals = performance.totalsForPage(pageId, from);
        return new CreatorDashboard.PageLine(
                page.pageId(), page.slug(), page.name(), page.category(), page.state(), page.verified(),
                page.followerCount(), role.name(),
                role.canPublish() && PageState.valueOf(page.state()).acceptsContent(),
                CreatorDashboard.Performance.of(totals));
    }

    /** Exposed for the controller's parameter documentation, so the ceiling is stated in one place. */
    public static Duration maxWindow() {
        return Duration.ofDays(MAX_WINDOW_DAYS);
    }
}
