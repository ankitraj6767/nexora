package com.nexora.admin.domain;

import com.nexora.analytics.api.AccountStateSnapshots;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * The operations dashboard.
 *
 * <h2>Where the figures come from: the account-state rollup, live only as a fallback</h2>
 * The overview reports account <em>state</em> — totals by state, registrations and {@code last_active_at}
 * windows — which the event-derived rollup ({@code analytics_daily_metric}) does not hold. So it has its own:
 * {@code analytics_account_state_daily} (V1068), which {@code DailyMetricsWorker} upserts on every hourly pass from
 * {@code identity.api.AccountAdministration.totals} — the same port and the same definitions as the live path.
 * Read here through {@code analytics.api.AccountStateSnapshots}, since nothing outside {@code analytics} reads its
 * tables ({@code MODULE_BOUNDARIES.md} rule 1).
 *
 * <p>{@link #select} decides, and the rule is the whole contract:
 * <ul>
 *   <li><b>ROLLUP</b> when the newest snapshot was taken within {@link #FRESHNESS} (two rollup intervals). Every
 *       figure is labelled {@link MetricSource#ROLLUP} and {@code computedAt} is the snapshot's own instant, so the
 *       page says how old the numbers are.</li>
 *   <li><b>LIVE</b> when no snapshot exists yet — a fresh environment, or before the first pass — or when the newest
 *       is stale because the worker has stopped. A stale "registered in the last 24 hours" is a different number
 *       wearing the same label, so it is not served; the live count is, and a caveat says why.</li>
 * </ul>
 * It is all-or-nothing on purpose: a dashboard mixing a snapshot's totals with live windows would disagree with
 * itself by whatever changed in between.
 *
 * <h2>Every figure is labelled with what it actually measures</h2>
 * {@code activeLast24h} counts accounts whose {@code last_active_at} moved, which means "made an
 * authenticated request". That is not the same as engagement and it is not the DAU any product analyst
 * would compute. The field names and the response's {@code caveats} say so, because a number on a
 * dashboard acquires authority it has not earned the moment somebody quotes it in a meeting.
 */
@Service
public class AdminDashboardService {

    /**
     * How old the newest snapshot may be and still be served. Two default rollup intervals
     * ({@code nexora.analytics.rollup.interval-ms}, one hour): one missed pass is tolerated, two are not.
     */
    static final Duration FRESHNESS = Duration.ofHours(2);

    private static final List<String> FIELDS = List.of(
            "totalAccounts", "accountsByState", "registeredLast24h", "registeredLast7d", "activeLast24h",
            "activeLast7d", "activeLast30d", "staffAccounts");

    private final AccountAdministration accounts;
    private final AccountStateSnapshots snapshots;
    private final Clock clock;

    @Autowired
    public AdminDashboardService(AccountAdministration accounts, AccountStateSnapshots snapshots, Clock clock) {
        this.accounts = accounts;
        this.snapshots = snapshots;
        this.clock = clock;
    }

    /** No rollup available: every figure is live. */
    public AdminDashboardService(AccountAdministration accounts, Clock clock) {
        this(accounts, Optional::empty, clock);
    }

    /** Every figure's source, keyed by the {@link Overview} field name so a client can badge each number. */
    static Map<String, MetricSource> sources(MetricSource source) {
        Map<String, MetricSource> sources = new java.util.LinkedHashMap<>();
        for (String field : FIELDS) {
            sources.put(field, source);
        }
        return java.util.Collections.unmodifiableMap(sources);
    }

    /** Which source the overview reads from, and why. */
    public enum Choice {
        /** A snapshot within {@link #FRESHNESS}. */
        ROLLUP,
        /** No snapshot has been written yet. */
        LIVE_NO_ROLLUP,
        /** The newest snapshot is older than {@link #FRESHNESS}: the worker is behind or stopped. */
        LIVE_STALE_ROLLUP
    }

    /**
     * The freshness rule. Pure, so it can be tested without a clock or a database.
     *
     * <p>A snapshot stamped slightly in the future (another instance's clock running ahead) counts as fresh: it is
     * the newest information there is.
     */
    static Choice select(Optional<AccountStateSnapshots.Snapshot> latest, Instant now) {
        if (latest.isEmpty()) {
            return Choice.LIVE_NO_ROLLUP;
        }
        return latest.get().computedAt().isBefore(now.minus(FRESHNESS))
                ? Choice.LIVE_STALE_ROLLUP
                : Choice.ROLLUP;
    }

    @Transactional(readOnly = true)
    public Overview overview() {
        Instant now = clock.instant();
        Optional<AccountStateSnapshots.Snapshot> latest = latestSnapshot();
        Choice choice = select(latest, now);
        if (choice == Choice.ROLLUP) {
            AccountStateSnapshots.Snapshot s = latest.get();
            return new Overview(
                    s.computedAt(),
                    s.totalAccounts(),
                    s.accountsByState(),
                    s.registeredLast24h(),
                    s.registeredLast7d(),
                    s.activeLast24h(),
                    s.activeLast7d(),
                    s.activeLast30d(),
                    s.staffAccounts(),
                    caveats(choice, latest),
                    sources(MetricSource.ROLLUP));
        }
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
                caveats(choice, latest),
                sources(MetricSource.LIVE));
    }

    /**
     * The snapshot, or empty when the rollup cannot be read. An unreadable rollup table must not take the dashboard
     * down when the live path can still answer.
     */
    private Optional<AccountStateSnapshots.Snapshot> latestSnapshot() {
        try {
            return snapshots.latest();
        } catch (RuntimeException e) {
            return Optional.empty();
        }
    }

    static List<String> caveats(Choice choice, Optional<AccountStateSnapshots.Snapshot> latest) {
        List<String> caveats = new ArrayList<>();
        caveats.add(switch (choice) {
            case ROLLUP -> "Account figures are from the account-state rollup (analytics_account_state_daily, "
                    + "written hourly by DailyMetricsWorker), taken at the time shown. The 24-hour, 7-day and "
                    + "30-day windows are relative to that time.";
            case LIVE_NO_ROLLUP -> "Account figures are computed live from identity_user: the account-state rollup "
                    + "(written hourly by DailyMetricsWorker) has no snapshot yet. They are correct and not cheap "
                    + "at scale.";
            case LIVE_STALE_ROLLUP -> "Account figures are computed live from identity_user because the newest "
                    + "account-state snapshot (" + latest.map(s -> s.computedAt().toString()).orElse("unknown")
                    + ") is more than " + FRESHNESS.toHours() + " hours old. DailyMetricsWorker is behind or "
                    + "stopped.";
        });
        caveats.add("\"Active\" means last_active_at moved, i.e. the account made an authenticated request. It is "
                + "not an engagement measure and should not be quoted as DAU; the rollup's DAU/WAU/MAU are on the "
                + "analytics audience view.");
        caveats.add("Daily volumes — posts, comments, short videos, messages, follows, friendships, reports and "
                + "moderation decisions — are the dashboard series (content and messaging volume). Moderation queue "
                + "depth is on /moderation/queues.");
        return List.copyOf(caveats);
    }

    /**
     * @param computedAt    when the figures were computed: the snapshot's own instant when read from the rollup
     * @param caveats       what each number does and does not mean. Part of the response rather than the
     *                      documentation, because the person reading the dashboard is not the person who read
     *                      the docs
     * @param metricSources per figure, {@code ROLLUP} or {@code LIVE}; always all one or the other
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
        /** Read from the account-state rollup's newest snapshot. */
        ROLLUP,
        /** Computed from the owning table at request time. */
        LIVE
    }
}
