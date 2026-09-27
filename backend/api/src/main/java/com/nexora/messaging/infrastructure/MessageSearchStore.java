package com.nexora.messaging.infrastructure;

import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Full-text search over one account's own messages.
 *
 * <h2>The visibility predicate is the query</h2>
 * Every rule the history read applies is in the SQL, so nothing outside what the searcher could scroll to is ever
 * a candidate:
 * <ul>
 *   <li>only conversations where the searcher is a <em>current</em> participant ({@code left_at IS NULL});</li>
 *   <li>only messages sent at or after they joined ({@code created_at >= joined_at}) — a re-added group member
 *       cannot search the history they were outside of;</li>
 *   <li>not unsent ({@code deleted_at IS NULL}), not hidden for this searcher, not a system line;</li>
 *   <li>not a conversation where the searcher is the recipient of a still-pending message request — that thread's
 *       preview is withheld until they accept it, and search would be a way round that.</li>
 * </ul>
 * Blocks are applied by the caller over the senders of the page, because they live in another module.
 *
 * <p>The SQL is assembled from fixed fragments only; every value is a bound parameter.
 */
@Repository
public class MessageSearchStore {

    /** Queries shorter than this use a substring match; see {@code V1032}. */
    public static final int FULL_TEXT_MIN_LENGTH = 3;

    private final NamedParameterJdbcTemplate named;

    public MessageSearchStore(JdbcTemplate jdbc) {
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** One hit: enough to load and project the message through the ordinary path. */
    public record Hit(UUID messageId, UUID conversationId, Instant sentAt) {
    }

    /**
     * @param conversationId restrict to one conversation, or null for all of the searcher's
     * @param afterSentAt    with {@code afterId}, the last hit of the previous page (newest first); null for the first
     */
    public List<Hit> search(UUID userId, String query, UUID conversationId, Instant afterSentAt, UUID afterId,
                            int limit) {
        MapSqlParameterSource params = new MapSqlParameterSource()
                .addValue("userId", userId)
                .addValue("limit", limit);
        StringBuilder sql = new StringBuilder("""
                SELECT m.id, m.conversation_id, m.created_at
                  FROM messaging_participant p
                  JOIN messaging_message m ON m.conversation_id = p.conversation_id
                  LEFT JOIN messaging_message_hidden h
                         ON h.conversation_id = m.conversation_id AND h.message_id = m.id AND h.user_id = p.user_id
                 WHERE p.user_id = :userId
                   AND p.left_at IS NULL
                   AND m.created_at >= p.joined_at
                   AND m.deleted_at IS NULL
                   AND m.kind <> 'SYSTEM'
                   AND m.body IS NOT NULL
                   AND h.message_id IS NULL
                   AND NOT EXISTS (SELECT 1 FROM messaging_request r
                                    WHERE r.conversation_id = m.conversation_id
                                      AND r.recipient_id = :userId
                                      AND r.state = 'PENDING')
                """);
        if (conversationId != null) {
            sql.append("   AND p.conversation_id = :conversationId\n");
            params.addValue("conversationId", conversationId);
        }
        if (query.codePointCount(0, query.length()) >= FULL_TEXT_MIN_LENGTH) {
            sql.append("   AND m.search_vector @@ plainto_tsquery('simple', :query)\n");
            params.addValue("query", query);
        } else {
            sql.append("   AND m.body ILIKE :pattern ESCAPE '\\'\n");
            params.addValue("pattern", "%" + escapeLike(query) + "%");
        }
        if (afterSentAt != null) {
            sql.append("   AND (m.created_at < :afterAt OR (m.created_at = :afterAt AND m.id < :afterId))\n");
            params.addValue("afterAt", afterSentAt.atOffset(java.time.ZoneOffset.UTC)).addValue("afterId", afterId);
        }
        sql.append(" ORDER BY m.created_at DESC, m.id DESC\n LIMIT :limit");
        return named.query(sql.toString(), params, (rs, row) -> new Hit(
                rs.getObject("id", UUID.class),
                rs.getObject("conversation_id", UUID.class),
                rs.getTimestamp("created_at").toInstant()));
    }

    /** Escapes LIKE metacharacters so a query of "50%" matches the text "50%", not everything. */
    static String escapeLike(String raw) {
        return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }
}
