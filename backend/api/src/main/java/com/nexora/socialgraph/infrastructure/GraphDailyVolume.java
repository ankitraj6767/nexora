package com.nexora.socialgraph.infrastructure;

import com.nexora.platform.metrics.DailyVolumeSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Set;

/**
 * New follows and new friendships per window, for the platform volume rollup. Counts only — no pair, no account
 * ({@link DailyVolumeSource}).
 *
 * <h2>Follows include ones already removed</h2>
 * An unfollow deletes the {@code socialgraph_follow} row, so the edge table alone counts only follows that survive.
 * {@code socialgraph_follower_daily.gained_removed} (V1048) records, per day, the ACTIVE edges created that day and
 * since removed; adding it gives every follow that began that day — the same definition the creator follower chart
 * uses. Removals by account erasure are not recorded there, so an erased account's follows drop out. Pending
 * requests are not follows until accepted, and an accepted request counts on the day it was requested (the edge's
 * {@code created_at}).
 *
 * <h2>Friendships are survivors</h2>
 * An unfriend deletes the {@code socialgraph_friendship} row and nothing records it per day, so a friendship made
 * and ended within the recompute window is not counted. Stated rather than approximated.
 */
@Component
public class GraphDailyVolume implements DailyVolumeSource {

    private final JdbcTemplate jdbc;

    public GraphDailyVolume(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<Measure> measures() {
        return Set.of(Measure.FOLLOWS, Measure.FRIENDSHIPS);
    }

    @Override
    @Transactional(readOnly = true)
    public long count(Measure measure, Instant from, Instant to) {
        return switch (measure) {
            case FOLLOWS -> follows(from, to);
            case FRIENDSHIPS -> scalar(
                    "SELECT count(*) FROM socialgraph_friendship WHERE created_at >= ? AND created_at < ?",
                    Timestamp.from(from), Timestamp.from(to));
            default -> throw new IllegalArgumentException("socialgraph does not count " + measure);
        };
    }

    private long follows(Instant from, Instant to) {
        long surviving = scalar("""
                SELECT count(*) FROM socialgraph_follow
                 WHERE state = 'ACTIVE' AND created_at >= ? AND created_at < ?
                """, Timestamp.from(from), Timestamp.from(to));
        // follower_daily is keyed by UTC day, so the removed-edge top-up is by day: exact for the worker's whole-day
        // windows, which is the only way this is called.
        LocalDate firstDay = LocalDate.ofInstant(from, ZoneOffset.UTC);
        LocalDate endDay = LocalDate.ofInstant(to, ZoneOffset.UTC);
        long removed = scalar("""
                SELECT coalesce(sum(gained_removed), 0) FROM socialgraph_follower_daily
                 WHERE day >= ? AND day < ?
                """, java.sql.Date.valueOf(firstDay), java.sql.Date.valueOf(endDay));
        return surviving + removed;
    }

    private long scalar(String sql, Object... args) {
        Long n = jdbc.queryForObject(sql, Long.class, args);
        return n == null ? 0 : n;
    }
}
