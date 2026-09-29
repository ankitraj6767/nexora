package com.nexora.posts.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * {@code posts_post.impression_count}, {@code posts_post.unique_viewer_count} and
 * {@code posts_post_viewer_sketch}.
 *
 * <p>JDBC rather than JPA, for the reason {@link LinkPreviewStore} gives, and one more that matters here: the
 * counters are incremented in SQL ({@code impression_count = impression_count + ?}), never read-modify-written
 * through an entity, so a concurrently loaded {@code PostEntity} cannot write a stale value back over them.
 * {@code PostEntity} maps both columns as not updatable for the same reason.
 */
@Repository
public class PostImpressionStore {

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate named;

    public PostImpressionStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** Author of each live post among {@code postIds}. Unknown and deleted ids are absent. */
    public Map<UUID, UUID> authorsOf(Collection<UUID> postIds) {
        Map<UUID, UUID> authors = new HashMap<>();
        if (postIds.isEmpty()) {
            return authors;
        }
        named.query("""
                SELECT id, author_id FROM posts_post
                 WHERE id IN (:ids) AND deleted_at IS NULL
                """, new MapSqlParameterSource("ids", postIds),
                rs -> {
                    authors.put(rs.getObject("id", UUID.class), rs.getObject("author_id", UUID.class));
                });
        return authors;
    }

    /**
     * The stored sketches for these posts, row-locked for the rest of the transaction so two aggregators could not
     * merge into the same sketch concurrently and lose one side's registers. (The feed aggregator already serialises
     * on its cursor row; this is the second lock, not the only one.)
     */
    public Map<UUID, byte[]> lockSketches(Collection<UUID> postIds) {
        Map<UUID, byte[]> sketches = new HashMap<>();
        if (postIds.isEmpty()) {
            return sketches;
        }
        named.query("""
                SELECT post_id, registers FROM posts_post_viewer_sketch
                 WHERE post_id IN (:ids)
                 ORDER BY post_id
                   FOR UPDATE
                """, new MapSqlParameterSource("ids", postIds),
                rs -> {
                    sketches.put(rs.getObject("post_id", UUID.class), rs.getBytes("registers"));
                });
        return sketches;
    }

    /** One post's new counters. */
    public record Update(UUID postId, long addImpressions, byte[] sketch, long uniqueViewers) {
    }

    /**
     * Applies a batch of updates: increments {@code impression_count}, sets the unique-viewer estimate and upserts
     * the sketch. The sketch insert selects from {@code posts_post}, so a post hard-deleted since
     * {@link #authorsOf} was read inserts nothing rather than failing the batch on the foreign key.
     */
    public void apply(List<Update> updates, Instant now) {
        if (updates.isEmpty()) {
            return;
        }
        var at = now.atOffset(ZoneOffset.UTC);
        // Ordered by id so concurrent writers (there should be none — see lockSketches) take row locks in one order.
        List<Update> ordered = new ArrayList<>(updates);
        ordered.sort(java.util.Comparator.comparing(Update::postId));

        List<Object[]> counters = new ArrayList<>(ordered.size());
        List<Object[]> sketches = new ArrayList<>(ordered.size());
        for (Update update : ordered) {
            counters.add(new Object[]{update.addImpressions(), update.addImpressions(), update.uniqueViewers(),
                    update.postId()});
            sketches.add(new Object[]{update.sketch(), at, update.postId()});
        }
        // The estimate is monotone (GREATEST: a sketch's estimate can dip slightly where linear counting hands over
        // to the raw estimator, and a viewer count that goes down reads as a bug) and never exceeds the impression
        // total (LEAST: every unique viewer is at least one impression, whatever the sketch's error says).
        // In SET, impression_count is the pre-update value, hence the increment is added again inside LEAST.
        jdbc.batchUpdate("""
                UPDATE posts_post
                   SET impression_count = impression_count + ?,
                       unique_viewer_count = LEAST(impression_count + ?, GREATEST(unique_viewer_count, ?))
                 WHERE id = ?
                """, counters);
        jdbc.batchUpdate("""
                INSERT INTO posts_post_viewer_sketch (post_id, registers, updated_at)
                SELECT p.id, ?, ? FROM posts_post p WHERE p.id = ?
                ON CONFLICT (post_id) DO UPDATE
                   SET registers = EXCLUDED.registers, updated_at = EXCLUDED.updated_at
                """, sketches);
    }

    /**
     * Adds a batch's impressions to each author's row for the UTC day of {@code now} ({@code posts_impression_daily},
     * V1071). The day is the batch's, not each view's: the batch carries no per-view time, and the aggregator runs
     * about a minute behind the markers, so only views in the last minute before midnight can land a day late.
     */
    public void addAuthorDaily(Map<UUID, Long> impressionsByAuthor, Instant now) {
        if (impressionsByAuthor.isEmpty()) {
            return;
        }
        java.sql.Date day = java.sql.Date.valueOf(now.atOffset(ZoneOffset.UTC).toLocalDate());
        var at = now.atOffset(ZoneOffset.UTC);
        // Ordered by author so concurrent writers take row locks in one order.
        List<Object[]> rows = new ArrayList<>(impressionsByAuthor.size());
        impressionsByAuthor.entrySet().stream()
                .filter(entry -> entry.getValue() != null && entry.getValue() > 0)
                .sorted(Map.Entry.comparingByKey())
                .forEach(entry -> rows.add(new Object[]{entry.getKey(), day, entry.getValue(), at}));
        if (rows.isEmpty()) {
            return;
        }
        jdbc.batchUpdate("""
                INSERT INTO posts_impression_daily (author_id, day, impressions, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT (author_id, day) DO UPDATE
                   SET impressions = posts_impression_daily.impressions + EXCLUDED.impressions,
                       updated_at = EXCLUDED.updated_at
                """, rows);
    }
}
