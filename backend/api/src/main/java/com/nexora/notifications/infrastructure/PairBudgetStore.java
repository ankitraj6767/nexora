package com.nexora.notifications.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The per-pair notification cap. An anti-harassment control, not a performance one.
 *
 * <p>{@code THREAT_MODEL.md} T-19: notification-based harassment. One account can reach another dozens of times
 * an hour without breaking any content rule — react to forty old posts, comment on each, mention them
 * repeatedly. Every individual action is permitted, and the aggregate is the attack. Rate-limiting the
 * <em>actions</em> would punish ordinary enthusiasm; capping the <em>notifications for that pair</em> stops the
 * pinging while leaving all the content in place and reportable.
 *
 * <h2>Dropping, not queueing</h2>
 * Past the cap the notification is discarded. It is not held for later delivery, because a queue that drains
 * an hour later delivers the harassment on a delay, and it is not marked delivered, because that would be a
 * lie in the one table an investigator would consult. The content still exists, still appears on the post, and
 * is still reportable — only the ping is suppressed.
 *
 * <h2>Two windows</h2>
 * Hourly bounds a burst; daily bounds a slow grind that stays under the hourly cap all day. Either alone is
 * trivially defeated by pacing.
 */
@Component
public class PairBudgetStore {

    /** Enough for a real conversation, far short of a barrage. */
    static final int HOURLY_CAP = 5;
    static final int DAILY_CAP = 15;

    private static final Duration HOUR = Duration.ofHours(1);
    private static final Duration DAY = Duration.ofDays(1);

    private final JdbcTemplate jdbc;

    public PairBudgetStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Consumes one notification from this pair's budget.
     *
     * <p>One statement, atomically. Read-then-write would let two concurrent reactions both observe four
     * consumed and both proceed, which is exactly the burst the cap exists to stop.
     *
     * <p>Window rollover happens inside the same statement: if {@code window_start} is more than an hour old
     * the hourly counter resets, and more than a day old resets both. Doing it here rather than in a cleanup
     * job means there is no window during which a stale row blocks a legitimate notification.
     *
     * @return true when the notification is within budget and should be delivered
     */
    public boolean tryConsume(UUID actorId, UUID targetId, Instant now) {
        Instant hourAgo = now.minus(HOUR);
        Instant dayAgo = now.minus(DAY);

        // Every parameter is explicitly cast. Without the casts PostgreSQL cannot resolve a placeholder that
        // appears only inside a CASE branch and rejects the whole statement with "could not determine data
        // type of parameter" — the same failure that cost a 500 on every timeline first page earlier in this
        // codebase. Inference is not something to rely on; stating the type is one word per parameter.
        List<Boolean> allowed = jdbc.query("""
                        INSERT INTO notifications_pair_budget
                            (actor_id, target_id, window_start, hourly_count, daily_count, updated_at)
                        VALUES (?::uuid, ?::uuid, ?::timestamptz, 1, 1, ?::timestamptz)
                        ON CONFLICT (actor_id, target_id) DO UPDATE SET
                            window_start = CASE
                                WHEN notifications_pair_budget.window_start < ?::timestamptz
                                THEN ?::timestamptz
                                ELSE notifications_pair_budget.window_start
                            END,
                            hourly_count = CASE
                                WHEN notifications_pair_budget.window_start < ?::timestamptz THEN 1
                                ELSE notifications_pair_budget.hourly_count + 1
                            END,
                            daily_count = CASE
                                WHEN notifications_pair_budget.window_start < ?::timestamptz THEN 1
                                ELSE notifications_pair_budget.daily_count + 1
                            END,
                            updated_at = ?::timestamptz
                        RETURNING (hourly_count <= ?::int AND daily_count <= ?::int) AS allowed
                        """,
                (rs, rowNum) -> rs.getBoolean("allowed"),
                actorId, targetId, utc(now), utc(now),
                utc(dayAgo), utc(now),
                utc(hourAgo),
                utc(dayAgo),
                utc(now),
                HOURLY_CAP, DAILY_CAP);

        // Fail open on an unexpected empty result. A budget row that cannot be read is an infrastructure
        // problem, and silently suppressing every notification would be a far more visible product failure
        // than briefly permitting one over the cap.
        return allowed.isEmpty() || allowed.get(0);
    }

    /** Current consumption for a pair, for tests and for an investigator. */
    public Consumption read(UUID actorId, UUID targetId) {
        return jdbc.query("""
                        SELECT hourly_count, daily_count, window_start
                          FROM notifications_pair_budget
                         WHERE actor_id = ? AND target_id = ?
                        """,
                (rs, rowNum) -> new Consumption(
                        rs.getInt("hourly_count"),
                        rs.getInt("daily_count"),
                        rs.getTimestamp("window_start").toInstant()),
                actorId, targetId).stream().findFirst()
                .orElse(new Consumption(0, 0, null));
    }

    public record Consumption(int hourly, int daily, Instant windowStart) {
    }

    /**
     * The canonical binding for a {@code timestamptz} parameter.
     *
     * <p>{@code Instant} is not in the JDBC type map, so the driver falls back to {@code setObject} and the
     * behaviour depends on driver version. {@code OffsetDateTime} at UTC is the mapping pgjdbc documents for
     * {@code timestamptz}, and the process runs in UTC anyway.
     */
    private static java.time.OffsetDateTime utc(Instant instant) {
        return instant.atOffset(java.time.ZoneOffset.UTC);
    }
}
