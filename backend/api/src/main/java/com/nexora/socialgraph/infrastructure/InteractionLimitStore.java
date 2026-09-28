package com.nexora.socialgraph.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code socialgraph_interaction_limit} (V1004, shaped by V1054). One row per owner.
 *
 * <p>Every read filters {@code expires_at > now}, which is the whole of "expires automatically": a lapsed row is
 * inert the instant it lapses, and is replaced by the next PUT or removed by DELETE or erasure.
 */
@Component
public class InteractionLimitStore {

    private static final RowMapper<Row> ROW = (rs, n) -> new Row(
            rs.getObject("user_id", UUID.class),
            rs.getTimestamp("enabled_at").toInstant(),
            rs.getTimestamp("expires_at").toInstant(),
            rs.getBoolean("limit_comments"),
            rs.getBoolean("limit_messages"),
            rs.getBoolean("limit_mentions"),
            rs.getBoolean("non_followers"),
            rs.getBoolean("recent_followers"));

    private static final String COLUMNS = """
            user_id, enabled_at, expires_at, limit_comments, limit_messages, limit_mentions,
            non_followers, recent_followers""";

    private final JdbcTemplate jdbc;

    public InteractionLimitStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Creates or replaces the owner's limit. */
    public void upsert(Row row) {
        jdbc.update("""
                INSERT INTO socialgraph_interaction_limit
                    (user_id, enabled_at, expires_at, reason, limit_comments, limit_messages, limit_mentions,
                     non_followers, recent_followers, updated_at)
                VALUES (?::uuid, ?::timestamptz, ?::timestamptz, NULL, ?, ?, ?, ?, ?, ?::timestamptz)
                ON CONFLICT (user_id) DO UPDATE SET
                    enabled_at = EXCLUDED.enabled_at,
                    expires_at = EXCLUDED.expires_at,
                    limit_comments = EXCLUDED.limit_comments,
                    limit_messages = EXCLUDED.limit_messages,
                    limit_mentions = EXCLUDED.limit_mentions,
                    non_followers = EXCLUDED.non_followers,
                    recent_followers = EXCLUDED.recent_followers,
                    updated_at = EXCLUDED.updated_at
                """,
                row.userId(), utc(row.enabledAt()), utc(row.expiresAt()),
                row.comments(), row.messages(), row.mentions(), row.nonFollowers(), row.recentFollowers(),
                utc(row.enabledAt()));
    }

    public int delete(UUID userId) {
        return jdbc.update("DELETE FROM socialgraph_interaction_limit WHERE user_id = ?::uuid", userId);
    }

    public Optional<Row> findActive(UUID userId, Instant now) {
        return jdbc.query("SELECT " + COLUMNS + """
                         FROM socialgraph_interaction_limit
                        WHERE user_id = ?::uuid AND expires_at > ?::timestamptz
                        """, ROW, userId, utc(now)).stream().findFirst();
    }

    /** Active limits among several owners, in one read. */
    public List<Row> findActiveAmong(Collection<UUID> userIds, Instant now) {
        if (userIds.isEmpty()) {
            return List.of();
        }
        return jdbc.query(con -> {
            var ps = con.prepareStatement("SELECT " + COLUMNS + """
                     FROM socialgraph_interaction_limit
                    WHERE user_id = ANY (?) AND expires_at > ?
                    """);
            ps.setArray(1, con.createArrayOf("uuid", userIds.toArray()));
            ps.setTimestamp(2, Timestamp.from(now));
            return ps;
        }, ROW);
    }

    private static OffsetDateTime utc(Instant instant) {
        return instant.atOffset(ZoneOffset.UTC);
    }

    /**
     * @param comments        limits comments on the owner's posts
     * @param messages        limits direct messages (they go to message requests)
     * @param mentions        limits mentions of the owner
     * @param nonFollowers    applies to accounts that do not follow the owner
     * @param recentFollowers applies to accounts whose follow is younger than seven days
     */
    public record Row(UUID userId, Instant enabledAt, Instant expiresAt, boolean comments, boolean messages,
                      boolean mentions, boolean nonFollowers, boolean recentFollowers) {
    }
}
