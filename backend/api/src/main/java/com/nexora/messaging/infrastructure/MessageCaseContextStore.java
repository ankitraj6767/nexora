package com.nexora.messaging.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** The keyset reads behind {@code MessageCaseContext}: an anchor and its neighbours in one conversation. */
@Component
public class MessageCaseContextStore {

    private static final String COLUMNS =
            "id, sender_id, kind, body, created_at, edited_at, deleted_at, deleted_scope";

    private final JdbcTemplate jdbc;

    public MessageCaseContextStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<Row> anchor(UUID conversationId, UUID messageId) {
        return jdbc.query("SELECT " + COLUMNS + " FROM messaging_message WHERE id = ? AND conversation_id = ?",
                mapper(), messageId, conversationId).stream().findFirst();
    }

    public List<Row> before(UUID conversationId, Instant at, UUID id, int limit) {
        return jdbc.query("SELECT " + COLUMNS + " FROM messaging_message WHERE conversation_id = ?"
                        + " AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?",
                mapper(), conversationId, Timestamp.from(at), id, limit);
    }

    public List<Row> after(UUID conversationId, Instant at, UUID id, int limit) {
        return jdbc.query("SELECT " + COLUMNS + " FROM messaging_message WHERE conversation_id = ?"
                        + " AND (created_at, id) > (?, ?) ORDER BY created_at ASC, id ASC LIMIT ?",
                mapper(), conversationId, Timestamp.from(at), id, limit);
    }

    /**
     * The conversation a message is in, from its id alone. {@code messaging_message} is partitioned by
     * conversation, so this probes every partition's primary key; for the audited, human-initiated case read only.
     */
    public Optional<UUID> conversationOf(UUID messageId) {
        return jdbc.queryForList("SELECT conversation_id FROM messaging_message WHERE id = ?", UUID.class,
                messageId).stream().findFirst();
    }

    /** {@link #before}, not earlier than {@code notBefore}. */
    public List<Row> before(UUID conversationId, Instant at, UUID id, Instant notBefore, int limit) {
        return jdbc.query("SELECT " + COLUMNS + " FROM messaging_message WHERE conversation_id = ?"
                        + " AND (created_at, id) < (?, ?) AND created_at >= ?"
                        + " ORDER BY created_at DESC, id DESC LIMIT ?",
                mapper(), conversationId, Timestamp.from(at), id, Timestamp.from(notBefore), limit);
    }

    /** {@link #after}, not later than {@code notAfter}. */
    public List<Row> after(UUID conversationId, Instant at, UUID id, Instant notAfter, int limit) {
        return jdbc.query("SELECT " + COLUMNS + " FROM messaging_message WHERE conversation_id = ?"
                        + " AND (created_at, id) > (?, ?) AND created_at <= ?"
                        + " ORDER BY created_at ASC, id ASC LIMIT ?",
                mapper(), conversationId, Timestamp.from(at), id, Timestamp.from(notAfter), limit);
    }

    private static RowMapper<Row> mapper() {
        return (rs, i) -> new Row(rs.getObject("id", UUID.class), rs.getObject("sender_id", UUID.class),
                rs.getString("kind"), rs.getString("body"), rs.getTimestamp("created_at").toInstant(),
                rs.getTimestamp("edited_at") == null ? null : rs.getTimestamp("edited_at").toInstant(),
                rs.getTimestamp("deleted_at") != null && "EVERYONE".equals(rs.getString("deleted_scope")));
    }

    public record Row(UUID id, UUID senderId, String kind, String body, Instant createdAt, Instant editedAt,
                      boolean unsent) {
        @Override
        public String toString() {
            return "Row[%s]".formatted(id);
        }
    }
}
