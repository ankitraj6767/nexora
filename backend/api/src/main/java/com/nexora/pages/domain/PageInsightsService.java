package com.nexora.pages.domain;

import com.nexora.pages.api.PageInsights;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.infrastructure.PageFollowerRepository;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * A page's audience numbers.
 *
 * <h2>Computed on read, not precomputed</h2>
 * There is no rollup table and no nightly job. The window is capped at {@link #MAX_WINDOW_DAYS} days and each
 * day is one indexed count over {@code pages_follower}, so the worst case is 90 index scans on a table keyed by
 * {@code (page_id, user_id)} — cheap, and bounded by the cap rather than by how popular the page is.
 *
 * <p>A rollup would be the right answer if this were a hot path. It is not: a page's admins look at it
 * occasionally, and precomputing means a second source of truth to reconcile. If it ever becomes hot the fix is
 * {@code analytics_daily_metric}, which already exists for exactly this shape.
 *
 * <h2>Any role holder may read, including {@code ANALYST}</h2>
 * That is the whole reason {@code ANALYST} exists: "let the agency see the numbers" should not require handing
 * over the ability to post. The gate is {@link PageAuthority#require} with {@link PageRole#ANALYST} as the
 * minimum, which every role satisfies.
 */
@Service
public class PageInsightsService {

    /** The longest window a single request may ask for. */
    public static final int MAX_WINDOW_DAYS = 90;

    /** The default window, when the caller names none. */
    private static final int DEFAULT_WINDOW_DAYS = 28;

    private final PageAuthority authority;
    private final PageFollowerRepository followers;
    private final Clock clock;

    public PageInsightsService(PageAuthority authority,
                              PageFollowerRepository followers,
                              Clock clock) {
        this.authority = authority;
        this.followers = followers;
        this.clock = clock;
    }

    /**
     * Follower growth over a window.
     *
     * @param days the window length, clamped to {@code 1..}{@link #MAX_WINDOW_DAYS}. Clamped rather than refused:
     *             a client asking for a year is asking a reasonable question badly, and a 400 there teaches
     *             nothing that a shorter chart does not
     */
    @Transactional(readOnly = true)
    public PageInsights forPage(NexoraPrincipal actor, UUID pageId, Integer days) {
        PageAuthority.Resolved resolved = authority.require(actor, pageId, PageRole.ANALYST);
        PageEntity page = resolved.page();

        int window = days == null || days <= 0
                ? DEFAULT_WINDOW_DAYS
                : Math.min(days, MAX_WINDOW_DAYS);

        Instant now = clock.instant();
        // Day boundaries in UTC, so two admins in different timezones see the same chart for the same page.
        // Documented on PageInsights.DailyPoint rather than silently localised.
        LocalDate today = LocalDate.ofInstant(now, ZoneOffset.UTC);
        LocalDate firstDay = today.minusDays(window - 1L);
        Instant from = firstDay.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant to = today.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();

        List<PageInsights.DailyPoint> series = new ArrayList<>(window);
        int gained = 0;
        for (int offset = 0; offset < window; offset++) {
            LocalDate day = firstDay.plusDays(offset);
            Instant dayStart = day.atStartOfDay(ZoneOffset.UTC).toInstant();
            Instant dayEnd = dayStart.plus(Duration.ofDays(1));
            int count = (int) followers.countGained(pageId, dayStart, dayEnd);
            gained += count;
            series.add(new PageInsights.DailyPoint(day.toString(), count));
        }

        return new PageInsights(pageId, from, to, page.getFollowerCount(), gained, true, series);
    }

    /**
     * The current follower count, without the series.
     *
     * <p>A separate method rather than a flag on {@link #forPage}, because the two have different costs — this is
     * one read and that is up to ninety — and a caller that only needs the number should not have to know to pass
     * {@code days = 1} to avoid paying for a chart.
     */
    @Transactional(readOnly = true)
    public int followerCount(NexoraPrincipal actor, UUID pageId) {
        return authority.require(actor, pageId, PageRole.ANALYST).page().getFollowerCount();
    }

    /**
     * Reconciles the denormalised follower count against the follower rows.
     *
     * <p>Reports drift rather than hiding it: the counter is advanced by targeted increments on the request path,
     * so it can only diverge through a bug or a manual write, and silently correcting one would remove the only
     * evidence that either happened. Admin-only, and it does correct — but it says by how much.
     *
     * @return the drift that was corrected, zero when the counter was already right
     */
    @Transactional
    public int reconcileFollowerCount(NexoraPrincipal actor, UUID pageId) {
        PageAuthority.Resolved resolved = authority.requireLockedAdmin(actor, pageId);
        PageEntity page = resolved.page();
        int stored = page.getFollowerCount();
        int actual = (int) followers.countByPage(pageId);
        if (stored == actual) {
            return 0;
        }
        page.setFollowerCount(actual);
        return actual - stored;
    }

    /** Refuses a window a caller should not be able to ask for. Kept for the controller's benefit. */
    public static int clampWindow(Integer days) {
        if (days == null || days <= 0) {
            return DEFAULT_WINDOW_DAYS;
        }
        if (days > MAX_WINDOW_DAYS) {
            throw NexoraException.validation("days", "TOO_LONG",
                    "Insights cover up to %d days.".formatted(MAX_WINDOW_DAYS));
        }
        return days;
    }
}
