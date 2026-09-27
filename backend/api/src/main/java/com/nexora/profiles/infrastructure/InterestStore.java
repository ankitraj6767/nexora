package com.nexora.profiles.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * {@code profiles_interest_topic} (the curated vocabulary seeded in {@code V1011}) and {@code profiles_interest}
 * (which topics each account chose).
 *
 * <p>JDBC for the same reason as {@code HashtagStore}: the vocabulary is read-only reference data and the
 * selection is replaced wholesale, neither of which wants an entity lifecycle.
 */
@Repository
public class InterestStore {

    private final JdbcTemplate jdbc;

    public InterestStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** One vocabulary entry. */
    public record Topic(UUID id, String key, String category, int sortOrder) {
    }

    /** The active vocabulary, in display order. */
    public List<Topic> activeTopics() {
        return jdbc.query("""
                SELECT id, key, category, sort_order FROM profiles_interest_topic
                 WHERE is_active
                 ORDER BY sort_order, key
                """, (rs, row) -> new Topic(rs.getObject("id", UUID.class), rs.getString("key"),
                rs.getString("category"), rs.getInt("sort_order")));
    }

    /** An account's chosen interests on active topics, in vocabulary order. */
    public List<com.nexora.profiles.domain.InterestChoice> chosenBy(UUID userId) {
        return jdbc.query("""
                SELECT t.id, t.key, t.category, i.source, i.created_at
                  FROM profiles_interest i
                  JOIN profiles_interest_topic t ON t.id = i.topic_id
                 WHERE i.user_id = ? AND t.is_active
                 ORDER BY t.sort_order, t.key
                """, (rs, row) -> new com.nexora.profiles.domain.InterestChoice(rs.getObject("id", UUID.class), rs.getString("key"),
                rs.getString("category"), rs.getString("source"), rs.getTimestamp("created_at").toInstant()),
                userId);
    }

    /**
     * Replaces an account's explicit interests with exactly these topics.
     *
     * <p>Delete-then-insert of the {@code EXPLICIT} rows only, in the caller's transaction. {@code DERIVED} rows —
     * none are written today, but the column exists for them — are not the person's choices and are not theirs to
     * replace through this path. A topic kept across the replacement keeps its original {@code created_at},
     * because "when did I pick this" should not reset every time the list is saved.
     */
    public void replaceExplicit(UUID userId, List<UUID> topicIds, Instant now) {
        if (topicIds.isEmpty()) {
            jdbc.update("DELETE FROM profiles_interest WHERE user_id = ? AND source = 'EXPLICIT'", userId);
            return;
        }
        UUID[] ids = topicIds.toArray(UUID[]::new);
        jdbc.update("""
                DELETE FROM profiles_interest
                 WHERE user_id = ? AND source = 'EXPLICIT' AND NOT (topic_id = ANY (?))
                """, ps -> {
                    ps.setObject(1, userId);
                    ps.setArray(2, ps.getConnection().createArrayOf("uuid", ids));
                });
        jdbc.update("""
                INSERT INTO profiles_interest (user_id, topic_id, weight, source, created_at)
                SELECT ?, t, 1.0, 'EXPLICIT', ? FROM unnest(?) AS t
                ON CONFLICT (user_id, topic_id) DO UPDATE SET source = 'EXPLICIT', weight = 1.0
                """, ps -> {
                    ps.setObject(1, userId);
                    ps.setObject(2, now.atOffset(java.time.ZoneOffset.UTC));
                    ps.setArray(3, ps.getConnection().createArrayOf("uuid", ids));
                });
    }
}
