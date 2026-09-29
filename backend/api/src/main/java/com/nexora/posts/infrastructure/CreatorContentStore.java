package com.nexora.posts.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Date;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The reads behind {@code posts.api.CreatorContent}.
 *
 * <p>JDBC rather than JPQL because two of the three are {@code GROUP BY day} aggregates, which JPQL expresses badly,
 * and the third returns ids only — loading entities to read one column would be the expensive way to do it.
 */
@Repository
public class CreatorContentStore {

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate named;

    public CreatorContentStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** Served by {@code posts_post_author_keyset_idx} (V1029), whose predicate this repeats. */
    public List<UUID> recentOwnPostIds(UUID authorId, int limit) {
        List<UUID> ids = new ArrayList<>(limit);
        jdbc.query("""
                SELECT id FROM posts_post
                 WHERE author_id = ? AND deleted_at IS NULL AND state = 'PUBLISHED'
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?
                """, rs -> {
            ids.add(rs.getObject("id", UUID.class));
        }, authorId, limit);
        return ids;
    }

    /** Served by {@code posts_post_original_created_idx} (V1071). */
    public Map<LocalDate, Long> sharesByDay(Collection<UUID> postIds, LocalDate from, LocalDate to) {
        Map<LocalDate, Long> byDay = new HashMap<>();
        if (postIds.isEmpty()) {
            return byDay;
        }
        named.query("""
                SELECT (created_at AT TIME ZONE 'UTC')::date AS day, COUNT(*) AS shares
                  FROM posts_post
                 WHERE original_post_id IN (:ids)
                   AND kind IN ('REPOST', 'QUOTE')
                   AND deleted_at IS NULL AND state = 'PUBLISHED'
                   AND created_at >= :from AND created_at < :to
                 GROUP BY 1
                """, new MapSqlParameterSource()
                        .addValue("ids", postIds)
                        .addValue("from", startOf(from))
                        .addValue("to", startOf(to.plusDays(1))),
                rs -> {
                    byDay.put(rs.getDate("day").toLocalDate(), rs.getLong("shares"));
                });
        return byDay;
    }

    /** The {@code posts_impression_daily} rows for one author, by primary key. */
    public Map<LocalDate, Long> impressionsByDay(UUID authorId, LocalDate from, LocalDate to) {
        Map<LocalDate, Long> byDay = new HashMap<>();
        jdbc.query("""
                SELECT day, impressions FROM posts_impression_daily
                 WHERE author_id = ? AND day BETWEEN ? AND ?
                """, rs -> {
            byDay.put(rs.getDate("day").toLocalDate(), rs.getLong("impressions"));
        }, authorId, Date.valueOf(from), Date.valueOf(to));
        return byDay;
    }

    private static Timestamp startOf(LocalDate day) {
        return Timestamp.from(day.atStartOfDay(ZoneOffset.UTC).toInstant());
    }
}
