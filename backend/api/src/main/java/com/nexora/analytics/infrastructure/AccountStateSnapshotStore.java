package com.nexora.analytics.infrastructure;

import com.nexora.analytics.api.AccountStateSnapshots;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

/**
 * Reads and writes {@code analytics_account_state_daily} (V1068).
 *
 * <p>Upserted, for the reason {@link AnalyticsMetricStore} gives: two worker instances and a redeploy will both run
 * the pass, and the second must overwrite today's row rather than fail on the key.
 */
@Repository
public class AccountStateSnapshotStore {

    private final JdbcTemplate jdbc;

    public AccountStateSnapshotStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Transactional
    public void upsert(AccountStateSnapshots.Snapshot snapshot) {
        jdbc.update("""
                INSERT INTO analytics_account_state_daily
                    (snapshot_date, computed_at, total_accounts, accounts_by_state, registered_last_24h,
                     registered_last_7d, active_last_24h, active_last_7d, active_last_30d, staff_accounts)
                VALUES (?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (snapshot_date) DO UPDATE
                   SET computed_at = excluded.computed_at,
                       total_accounts = excluded.total_accounts,
                       accounts_by_state = excluded.accounts_by_state,
                       registered_last_24h = excluded.registered_last_24h,
                       registered_last_7d = excluded.registered_last_7d,
                       active_last_24h = excluded.active_last_24h,
                       active_last_7d = excluded.active_last_7d,
                       active_last_30d = excluded.active_last_30d,
                       staff_accounts = excluded.staff_accounts
                 WHERE analytics_account_state_daily.computed_at <= excluded.computed_at
                """,
                java.sql.Date.valueOf(snapshot.snapshotDate()),
                Timestamp.from(snapshot.computedAt()),
                snapshot.totalAccounts(),
                byStateJson(snapshot.accountsByState()),
                snapshot.registeredLast24h(),
                snapshot.registeredLast7d(),
                snapshot.activeLast24h(),
                snapshot.activeLast7d(),
                snapshot.activeLast30d(),
                snapshot.staffAccounts());
    }

    /** The newest row, by day. */
    @Transactional(readOnly = true)
    public Optional<AccountStateSnapshots.Snapshot> latest() {
        List<AccountStateSnapshots.Snapshot> rows = jdbc.query("""
                SELECT snapshot_date, computed_at, total_accounts, accounts_by_state::text AS by_state,
                       registered_last_24h, registered_last_7d, active_last_24h, active_last_7d,
                       active_last_30d, staff_accounts
                  FROM analytics_account_state_daily
                 ORDER BY snapshot_date DESC
                 LIMIT 1
                """, (rs, i) -> new AccountStateSnapshots.Snapshot(
                rs.getDate("snapshot_date").toLocalDate(),
                rs.getTimestamp("computed_at").toInstant(),
                rs.getLong("total_accounts"),
                parseByState(rs.getString("by_state")),
                rs.getLong("registered_last_24h"),
                rs.getLong("registered_last_7d"),
                rs.getLong("active_last_24h"),
                rs.getLong("active_last_7d"),
                rs.getLong("active_last_30d"),
                rs.getLong("staff_accounts")));
        return rows.stream().findFirst();
    }

    /**
     * {@code {"ACTIVE":12,…}}, every state present. Built by hand because the keys are enum names and the values
     * longs — nothing that needs escaping — and it keeps an ObjectMapper out of a repository.
     */
    static String byStateJson(Map<NexoraPrincipal.AccountState, Long> byState) {
        Map<NexoraPrincipal.AccountState, Long> complete = new EnumMap<>(NexoraPrincipal.AccountState.class);
        for (NexoraPrincipal.AccountState state : NexoraPrincipal.AccountState.values()) {
            complete.put(state, byState == null ? 0L : byState.getOrDefault(state, 0L));
        }
        return complete.entrySet().stream()
                .map(entry -> "\"" + entry.getKey().name() + "\":" + entry.getValue())
                .collect(Collectors.joining(",", "{", "}"));
    }

    /**
     * The inverse of {@link #byStateJson}. Tolerant: a state name this build does not know is skipped and a missing
     * state reads as zero, so a row written by a newer or older build still renders.
     */
    static Map<NexoraPrincipal.AccountState, Long> parseByState(String json) {
        Map<NexoraPrincipal.AccountState, Long> out = new EnumMap<>(NexoraPrincipal.AccountState.class);
        for (NexoraPrincipal.AccountState state : NexoraPrincipal.AccountState.values()) {
            out.put(state, 0L);
        }
        if (json == null) {
            return out;
        }
        String body = json.strip();
        if (body.startsWith("{")) {
            body = body.substring(1);
        }
        if (body.endsWith("}")) {
            body = body.substring(0, body.length() - 1);
        }
        for (String pair : body.split(",")) {
            int colon = pair.indexOf(':');
            if (colon < 0) {
                continue;
            }
            String key = pair.substring(0, colon).strip().replace("\"", "");
            String value = pair.substring(colon + 1).strip();
            try {
                out.put(NexoraPrincipal.AccountState.valueOf(key), Long.parseLong(value));
            } catch (IllegalArgumentException e) {
                // Unknown state or a non-integer: skipped, see the method comment.
            }
        }
        return out;
    }
}
