package com.nexora.admin.domain;

import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * The operations dashboard.
 *
 * <h2>Where the figures come from, and why they are still live</h2>
 * {@code analytics.domain.DailyMetricsWorker} now writes {@code analytics_daily_metric} (and
 * {@code analytics_cohort}) hourly, so the earlier caveat — "no rollup writes it" — is no longer true and has been
 * corrected. The account figures here are still computed live from {@code identity_user}, and that is not an
 * oversight: the rollup does not contain them. It stores event-derived metrics (DAU/WAU/MAU from
 * {@code analytics_event}, engagement and counter-metrics), keyed by day, whereas this overview reports account
 * <em>state</em> — totals by state, registrations, and {@code last_active_at} windows. There is no rollup row for
 * "accounts suspended" or "registered in the last 24 hours" to prefer, and substituting the rollup's DAU for
 * {@code activeLast24h} would silently change the definition (consent-gated analytics actors versus accounts that
 * made an authenticated request) behind an unchanged field name.
 *
 * <p>So each figure is flagged with its source in {@link Overview#metricSources()} — additively, so existing
 * clients are unaffected — and every figure today is {@link MetricSource#LIVE}. The rollup's own metrics are served
 * by the analytics routes the console already reads ({@code /api/v1/analytics/...}); a per-day rollup preference
 * belongs there, and would need an {@code analytics.api} read port for {@code admin} to consume it, since nothing
 * outside {@code analytics} reads its tables ({@code MODULE_BOUNDARIES.md} rule 1). The live queries stay until an
 * account-state rollup exists with enough history to cut over to.
 *
 * <h2>Every figure is labelled with what it actually measures</h2>
 * {@code activeLast24h} counts accounts whose {@code last_active_at} moved, which means "made an
 * authenticated request". That is not the same as engagement and it is not the DAU any product analyst
 * would compute. The field names and the response's {@code caveats} say so, because a number on a
 * dashboard acquires authority it has not earned the moment somebody quotes it in a meeting.
 */
@Service
public class AdminDashboardService {

    private final AccountAdministration accounts;
    private final Clock clock;

    public AdminDashboardService(AccountAdministration accounts, Clock clock) {
        this.accounts = accounts;
        this.clock = clock;
    }

    /**
     * Every figure's source. All {@code LIVE}: see the class comment for why no figure here has a rollup row to
     * prefer. Keyed by the {@link Overview} field name so a client can badge each number.
     */
    static final Map<String, MetricSource> METRIC_SOURCES = orderedSources(
            "totalAccounts", "accountsByState", "registeredLast24h", "registeredLast7d", "activeLast24h",
            "activeLast7d", "activeLast30d", "staffAccounts");

    private static Map<String, MetricSource> orderedSources(String... fields) {
        Map<String, MetricSource> sources = new java.util.LinkedHashMap<>();
        for (String field : fields) {
            sources.put(field, MetricSource.LIVE);
        }
        return java.util.Collections.unmodifiableMap(sources);
    }

    @Transactional(readOnly = true)
    public Overview overview() {
        Instant now = clock.instant();
        AccountAdministration.AccountTotals totals = accounts.totals(now);

        return new Overview(
                now,
                totals.total(),
                totals.byState(),
                totals.registeredLast24h(),
                totals.registeredLast7d(),
                totals.activeLast24h(),
                totals.activeLast7d(),
                totals.activeLast30d(),
                totals.staffAccounts(),
                List.of(
                        "Account figures are computed live from identity_user, not from a rollup: the analytics "
                                + "rollup (analytics_daily_metric, written hourly by DailyMetricsWorker) holds "
                                + "event-derived metrics, not account state. They are correct and they are not "
                                + "cheap at scale.",
                        "\"Active\" means last_active_at moved, i.e. the account made an authenticated "
                                + "request. It is not an engagement measure and should not be quoted as DAU; the "
                                + "rollup's DAU/WAU/MAU are on the analytics audience view.",
                        "Content, moderation and messaging volumes are not on this overview. Engagement and "
                                + "counter-metrics from the rollup are on the analytics views; moderation queue "
                                + "depth is on /moderation/queues."),
                METRIC_SOURCES);
    }

    /**
     * @param caveats what each number does and does not mean. Part of the response rather than the
     *                documentation, because the person reading the dashboard is not the person who read
     *                the docs
     * @param metricSources per figure, {@code ROLLUP} or {@code LIVE}. Additive; every figure is {@code LIVE}
     *                      today
     */
    public record Overview(
            Instant computedAt,
            long totalAccounts,
            Map<NexoraPrincipal.AccountState, Long> accountsByState,
            long registeredLast24h,
            long registeredLast7d,
            long activeLast24h,
            long activeLast7d,
            long activeLast30d,
            long staffAccounts,
            List<String> caveats,
            Map<String, MetricSource> metricSources
    ) {
    }

    /** Where a figure was computed from. */
    public enum MetricSource {
        /** Read from a rollup row for the day. */
        ROLLUP,
        /** Computed from the owning table at request time. */
        LIVE
    }
}
