package com.nexora.feed.infrastructure;

import com.nexora.feed.domain.FeedImpressionWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code feed_impression_cursor}, and the range reads over {@code feed_seen_marker} that the impression count needs.
 *
 * <p>JDBC, and never mixed with JPA writes in the same transaction: {@code feed_seen_marker} is written by a native
 * {@code INSERT … ON CONFLICT} ({@link SeenMarkerRepository#record}), which executes immediately, so there is no
 * deferred {@code saveAll} for these reads to miss.
 *
 * <p>Every range read is served by {@code feed_seen_marker_reaper_idx (seen_at)}.
 */
@Repository
public class ImpressionCursorStore implements FeedImpressionWorker.Ledger {

    private final JdbcTemplate jdbc;

    public ImpressionCursorStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Optional<Instant> lockCursor(String name) {
        List<Timestamp> rows = jdbc.queryForList("""
                SELECT seen_at FROM feed_impression_cursor
                 WHERE name = ?
                   FOR UPDATE SKIP LOCKED
                """, Timestamp.class, name);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst().toInstant());
    }

    @Override
    public Optional<Instant> windowEnd(Instant after, Instant upper, int batchSize) {
        if (!upper.isAfter(after)) {
            return Optional.empty();
        }
        List<Timestamp> nth = jdbc.queryForList("""
                SELECT seen_at FROM feed_seen_marker
                 WHERE seen_at > ? AND seen_at < ?
                 ORDER BY seen_at
                 OFFSET ? LIMIT 1
                """, Timestamp.class, Timestamp.from(after), Timestamp.from(upper), Math.max(0, batchSize - 1));
        if (!nth.isEmpty()) {
            return Optional.of(nth.getFirst().toInstant());
        }
        Timestamp newest = jdbc.queryForObject("""
                SELECT max(seen_at) FROM feed_seen_marker
                 WHERE seen_at > ? AND seen_at < ?
                """, Timestamp.class, Timestamp.from(after), Timestamp.from(upper));
        return Optional.ofNullable(newest).map(Timestamp::toInstant);
    }

    @Override
    public List<FeedImpressionWorker.Marker> markersIn(Instant after, Instant through) {
        return jdbc.query("""
                SELECT user_id, post_id FROM feed_seen_marker
                 WHERE seen_at > ? AND seen_at <= ?
                """, (rs, row) -> new FeedImpressionWorker.Marker(
                        rs.getObject("user_id", UUID.class), rs.getObject("post_id", UUID.class)),
                Timestamp.from(after), Timestamp.from(through));
    }

    @Override
    public void advance(String name, Instant to) {
        jdbc.update("""
                UPDATE feed_impression_cursor SET seen_at = ?, updated_at = now()
                 WHERE name = ?
                """, Timestamp.from(to), name);
    }
}
