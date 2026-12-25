package com.nexora.admin.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * The dead-letter queue's staff list and the outbox reset that replays an entry.
 *
 * <p>JDBC for the keyset list (the repository's derived queries cannot express the cursor) and for the outbox reset,
 * which is the RB-15 procedure made into one guarded statement: only an <em>unpublished</em> outbox row is reset,
 * so a replay cannot re-run an event every handler already processed.
 */
@Component
public class DeadLetterAdminStore {

    private static final String COLUMNS = "id, original_event_id, consumer_name, event_type, aggregate_type, "
            + "aggregate_id, error, attempts, created_at, resolved_at, resolved_by, resolution_note";

    private final JdbcTemplate jdbc;

    public DeadLetterAdminStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** @param resolved null for both, true for resolved only, false for unresolved only */
    public List<Row> list(Boolean resolved, String eventType, String consumerName, Instant cursorAt, UUID cursorId,
                          int fetch) {
        StringBuilder sql = new StringBuilder("SELECT " + COLUMNS + " FROM platform_dead_letter_event WHERE 1 = 1");
        List<Object> args = new ArrayList<>();
        if (resolved != null) {
            sql.append(resolved ? " AND resolved_at IS NOT NULL" : " AND resolved_at IS NULL");
        }
        if (eventType != null) {
            sql.append(" AND event_type = ?");
            args.add(eventType);
        }
        if (consumerName != null) {
            sql.append(" AND consumer_name = ?");
            args.add(consumerName);
        }
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', created_at), id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), mapper(), args.toArray());
    }

    public Optional<String> payload(UUID id) {
        return jdbc.query("SELECT payload::text FROM platform_dead_letter_event WHERE id = ?",
                (rs, i) -> rs.getString(1), id).stream().findFirst();
    }

    /** The original outbox row's state, or empty when it no longer exists. */
    public Optional<OutboxState> outboxState(UUID eventId) {
        return jdbc.query("SELECT published_at, attempts, last_error FROM platform_outbox_event WHERE id = ?",
                (rs, i) -> new OutboxState(rs.getTimestamp(1) == null ? null : rs.getTimestamp(1).toInstant(),
                        rs.getInt(2), rs.getString(3)), eventId).stream().findFirst();
    }

    /** Immutable link only, so a replay can lock the outbox before loading the mutable ledger entity. */
    public Optional<UUID> originalEventId(UUID entryId) {
        return jdbc.query("SELECT original_event_id FROM platform_dead_letter_event WHERE id = ?",
                (rs, i) -> rs.getObject(1, UUID.class), entryId).stream().findFirst();
    }

    /** Outbox drain workers lock their event before recording a failure in the ledger; use the same order. */
    public boolean lockOutbox(UUID eventId) {
        return jdbc.query("SELECT id FROM platform_outbox_event WHERE id = ? FOR UPDATE",
                (rs, i) -> rs.getObject(1, UUID.class), eventId).size() == 1;
    }

    /** Resets an unpublished outbox row so the drain worker claims it again. False when it cannot be replayed. */
    public boolean resetOutbox(UUID eventId) {
        return jdbc.update("""
                UPDATE platform_outbox_event SET attempts = 0, last_error = NULL
                 WHERE id = ? AND published_at IS NULL
                """, eventId) == 1;
    }

    private static RowMapper<Row> mapper() {
        return (rs, i) -> new Row(rs.getObject("id", UUID.class), rs.getObject("original_event_id", UUID.class),
                rs.getString("consumer_name"), rs.getString("event_type"), rs.getString("aggregate_type"),
                rs.getObject("aggregate_id", UUID.class), rs.getString("error"), rs.getShort("attempts"),
                rs.getTimestamp("created_at").toInstant(),
                rs.getTimestamp("resolved_at") == null ? null : rs.getTimestamp("resolved_at").toInstant(),
                rs.getObject("resolved_by", UUID.class), rs.getString("resolution_note"));
    }

    public record Row(UUID id, UUID originalEventId, String consumerName, String eventType, String aggregateType,
                      UUID aggregateId, String error, short attempts, Instant createdAt, Instant resolvedAt,
                      UUID resolvedBy, String resolutionNote) {
    }

    public record OutboxState(Instant publishedAt, int attempts, String lastError) {
    }
}
