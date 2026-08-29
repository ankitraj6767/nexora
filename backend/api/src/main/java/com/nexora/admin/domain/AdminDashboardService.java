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
 * <h2>What this deliberately does not read</h2>
 * {@code analytics_daily_metric}, {@code analytics_cohort} and {@code moderation_sla_daily} all exist in
 * the schema and are the designed home for these figures. Nothing writes to them — there is no rollup
 * worker — so reading them would produce a dashboard of zeroes that looks like a platform with no users
 * rather than a platform with no rollup job.
 *
 * <p>So the counts here are computed live from {@code identity_user}, aggregated in SQL. That is a
 * deliberate trade: it is correct today and it will not stay cheap. The migration path is a nightly job
 * writing {@code analytics_daily_metric} and this class reading it, at which point the queries below are
 * deleted rather than kept as a fallback — two sources for one number is how a dashboard comes to disagree
 * with itself.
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
                        "Account figures are computed live from identity_user, not from a rollup. They are "
                                + "correct and they are not cheap at scale.",
                        "\"Active\" means last_active_at moved, i.e. the account made an authenticated "
                                + "request. It is not an engagement measure and should not be quoted as DAU.",
                        "Content, moderation and messaging volumes are absent because no rollup worker "
                                + "writes analytics_daily_metric yet. They are not zero — they are not "
                                + "measured."));
    }

    /**
     * @param caveats what each number does and does not mean. Part of the response rather than the
     *                documentation, because the person reading the dashboard is not the person who read
     *                the docs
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
            List<String> caveats
    ) {
    }
}
