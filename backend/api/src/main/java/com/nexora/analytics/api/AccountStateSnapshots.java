package com.nexora.analytics.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.time.Instant;
import java.time.LocalDate;
import java.util.Map;
import java.util.Optional;

/**
 * Read access to the account-state rollup ({@code analytics_account_state_daily}, V1068), for modules outside
 * {@code analytics}.
 *
 * <p>{@code DailyMetricsWorker} writes one row per UTC day, upserted on every hourly pass, from
 * {@code identity.api.AccountAdministration.totals} — so a snapshot means exactly what the live figures mean, taken
 * at {@link Snapshot#computedAt()}. Aggregate counts only; nothing here names an account, so there is no bucket rule
 * to apply.
 */
public interface AccountStateSnapshots {

    /** The newest snapshot, or empty when the worker has never written one. */
    Optional<Snapshot> latest();

    /**
     * @param snapshotDate    the UTC day the snapshot belongs to
     * @param computedAt      when it was taken; the 24h / 7d / 30d windows are relative to this instant
     * @param accountsByState every state, zeros included
     */
    record Snapshot(
            LocalDate snapshotDate,
            Instant computedAt,
            long totalAccounts,
            Map<NexoraPrincipal.AccountState, Long> accountsByState,
            long registeredLast24h,
            long registeredLast7d,
            long activeLast24h,
            long activeLast7d,
            long activeLast30d,
            long staffAccounts
    ) {
        public Snapshot {
            accountsByState = accountsByState == null ? Map.of() : Map.copyOf(accountsByState);
        }
    }
}
