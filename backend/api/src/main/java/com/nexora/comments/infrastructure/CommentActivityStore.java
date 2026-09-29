package com.nexora.comments.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The reads behind {@code comments.api.CommentActivity}. JDBC for the day buckets and for the keyset over a post set,
 * which JPQL cannot express as a row-value comparison.
 */
@Repository
public class CommentActivityStore {

    private final NamedParameterJdbcTemplate named;

    public CommentActivityStore(JdbcTemplate jdbc) {
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** Served by {@code comments_comment_post_published_created_idx} (V1071). */
    public Map<LocalDate, Long> publishedDailyOnPosts(Collection<UUID> postIds, LocalDate from, LocalDate to) {
        Map<LocalDate, Long> byDay = new HashMap<>();
        if (postIds.isEmpty()) {
            return byDay;
        }
        named.query("""
                SELECT (created_at AT TIME ZONE 'UTC')::date AS day, COUNT(*) AS comments
                  FROM comments_comment
                 WHERE post_id IN (:ids)
                   AND deleted_at IS NULL AND state = 'PUBLISHED'
                   AND created_at >= :from AND created_at < :to
                 GROUP BY 1
                """, new MapSqlParameterSource()
                        .addValue("ids", postIds)
                        .addValue("from", startOf(from))
                        .addValue("to", startOf(to.plusDays(1))),
                rs -> {
                    byDay.put(rs.getDate("day").toLocalDate(), rs.getLong("comments"));
                });
        return byDay;
    }

    /** One held row. {@code heldReason} null predates V1054 and reads as {@code CONTROLS}. */
    public record HeldRow(UUID id, UUID postId, UUID authorId, UUID parentCommentId, int depth, String body,
                          String heldReason, Instant createdAt, Instant editedAt) {
        @Override
        public String toString() {
            return "HeldRow[id=%s, post=%s]".formatted(id, postId);
        }
    }

    /**
     * Held, live comments on {@code postIds}, oldest first. Served by {@code comments_comment_held_keyset_idx}
     * (V1071). Two statements rather than {@code (:after IS NULL OR …)}, for the untyped-null reason
     * {@code PostRepository} documents.
     */
    public List<HeldRow> heldOnPosts(Collection<UUID> postIds, Instant afterCreatedAt, UUID afterId, int limit) {
        List<HeldRow> rows = new ArrayList<>(limit);
        if (postIds.isEmpty()) {
            return rows;
        }
        MapSqlParameterSource params = new MapSqlParameterSource()
                .addValue("ids", postIds)
                .addValue("limit", limit);
        String keyset = "";
        if (afterCreatedAt != null && afterId != null) {
            keyset = " AND (created_at, id) > (:afterCreatedAt, :afterId)";
            params.addValue("afterCreatedAt", Timestamp.from(afterCreatedAt)).addValue("afterId", afterId);
        }
        named.query("""
                SELECT id, post_id, author_id, parent_comment_id, depth, body, held_reason, created_at, edited_at
                  FROM comments_comment
                 WHERE post_id IN (:ids)
                   AND state = 'HELD' AND deleted_at IS NULL
                """ + keyset + """

                 ORDER BY created_at ASC, id ASC
                 LIMIT :limit
                """, params, rs -> {
            Timestamp edited = rs.getTimestamp("edited_at");
            rows.add(new HeldRow(
                    rs.getObject("id", UUID.class),
                    rs.getObject("post_id", UUID.class),
                    rs.getObject("author_id", UUID.class),
                    rs.getObject("parent_comment_id", UUID.class),
                    rs.getInt("depth"),
                    rs.getString("body"),
                    rs.getString("held_reason"),
                    rs.getTimestamp("created_at").toInstant(),
                    edited == null ? null : edited.toInstant()));
        });
        return rows;
    }

    private static Timestamp startOf(LocalDate day) {
        return Timestamp.from(day.atStartOfDay(ZoneOffset.UTC).toInstant());
    }
}
