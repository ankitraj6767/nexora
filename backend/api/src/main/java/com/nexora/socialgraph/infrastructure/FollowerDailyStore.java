package com.nexora.socialgraph.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Date;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * {@code socialgraph_follower_daily} (V1048), plus the per-day count of surviving follow edges it is read beside.
 *
 * <p>JDBC rather than an entity: the writes are single-statement upserts, which is what keeps two concurrent unfollows
 * of the same account from losing a count, and the reads are grouped aggregates with no row to map.
 */
@Component
public class FollowerDailyStore {

    private final JdbcTemplate jdbc;

    public FollowerDailyStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Records the removal of one ACTIVE follow of {@code followeeId}: {@code lost} on the day it was removed, and
     * {@code gained_removed} on the day it began, so the begin day's gains still count it. Both days in UTC.
     */
    public void recordRemoval(UUID followeeId, Instant followCreatedAt, Instant removedAt) {
        upsert(followeeId, day(followCreatedAt), 1, 0);
        upsert(followeeId, day(removedAt), 0, 1);
    }

    private void upsert(UUID followeeId, LocalDate day, int gainedRemoved, int lost) {
        jdbc.update("""
                INSERT INTO socialgraph_follower_daily (followee_id, day, gained_removed, lost)
                VALUES (?, ?, ?, ?)
                ON CONFLICT (followee_id, day) DO UPDATE
                   SET gained_removed = socialgraph_follower_daily.gained_removed + EXCLUDED.gained_removed,
                       lost = socialgraph_follower_daily.lost + EXCLUDED.lost
                """, followeeId, Date.valueOf(day), gainedRemoved, lost);
    }

    /**
     * Surviving ACTIVE follows of {@code followeeId} created on each UTC day in {@code [from, to]}. Served by
     * {@code socialgraph_follow_followers_keyset_idx} (V1038), whose leading columns are {@code (followee_id,
     * created_at)} under the same {@code state = 'ACTIVE'} predicate.
     */
    public Map<LocalDate, Long> survivingGainsByDay(UUID followeeId, LocalDate from, LocalDate to) {
        Map<LocalDate, Long> byDay = new HashMap<>();
        jdbc.query("""
                SELECT (created_at AT TIME ZONE 'UTC')::date AS day, COUNT(*) AS gained
                  FROM socialgraph_follow
                 WHERE followee_id = ? AND state = 'ACTIVE'
                   AND created_at >= ? AND created_at < ?
                 GROUP BY 1
                """, rs -> {
            byDay.put(rs.getDate("day").toLocalDate(), rs.getLong("gained"));
        }, followeeId, startOf(from), startOf(to.plusDays(1)));
        return byDay;
    }

    /** The counter rows for {@code followeeId} in {@code [from, to]}, keyed by day. */
    public Map<LocalDate, Counts> countersByDay(UUID followeeId, LocalDate from, LocalDate to) {
        Map<LocalDate, Counts> byDay = new HashMap<>();
        jdbc.query("""
                SELECT day, gained_removed, lost
                  FROM socialgraph_follower_daily
                 WHERE followee_id = ? AND day BETWEEN ? AND ?
                """, rs -> {
            byDay.put(rs.getDate("day").toLocalDate(),
                    new Counts(rs.getLong("gained_removed"), rs.getLong("lost")));
        }, followeeId, Date.valueOf(from), Date.valueOf(to));
        return byDay;
    }

    /** One counter row. */
    public record Counts(long gainedRemoved, long lost) {
        public static final Counts NONE = new Counts(0, 0);
    }

    private static LocalDate day(Instant instant) {
        return LocalDate.ofInstant(instant, ZoneOffset.UTC);
    }

    private static Timestamp startOf(LocalDate day) {
        return Timestamp.from(day.atStartOfDay(ZoneOffset.UTC).toInstant());
    }
}
