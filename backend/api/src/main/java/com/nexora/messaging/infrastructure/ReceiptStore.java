package com.nexora.messaging.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Delivery and read receipts.
 *
 * <p>Plain JDBC rather than an entity, for the reason {@code AuditWriter} states: this is an upsert with a
 * monotonic guard, which JPA expresses as read-then-write — two statements and a race where one will do. It is
 * also the highest-frequency write in messaging after the messages themselves, since opening a conversation
 * marks a whole page read at once.
 *
 * <h2>Every parameter is cast explicitly</h2>
 * {@code ?::uuid} and {@code ?::timestamptz}. Placeholders inside a {@code CASE} branch or an {@code ON CONFLICT}
 * update cannot have their type inferred, and PostgreSQL refuses the statement with <em>"could not determine data
 * type of parameter"</em>. Two notification upserts in this codebase failed with exactly that before the casts
 * were added. {@code Instant} is also not in the JDBC type map, so timestamps bind as {@link OffsetDateTime} at
 * UTC.
 *
 * <h2>{@code READ} never regresses to {@code DELIVERED}</h2>
 * The upsert's {@code WHERE} clause is what enforces it. Two devices on one account race constantly: the phone
 * reports read, the tablet's queued delivery ack lands a moment later, and without the guard the receipt would
 * flip back and the sender would watch a read message become unread.
 */
@Repository
public class ReceiptStore {

    private static final String DELIVERED = "DELIVERED";
    private static final String READ = "READ";

    private final JdbcTemplate jdbc;

    public ReceiptStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Records a receipt, never downgrading an existing one.
     *
     * <p>The state ordering is {@code DELIVERED < READ}. An incoming {@code DELIVERED} for a message already
     * marked {@code READ} is discarded by the {@code WHERE}, which is the monotonic guard described in the class
     * comment. An incoming {@code READ} always wins and moves the timestamp.
     *
     * @return 1 when a receipt was inserted or upgraded, 0 when the guard discarded it (a repeated delivery ack, or
     *         a delivery for a message already read) — so a caller can announce only real changes
     */
    public int record(UUID conversationId, UUID messageId, UUID userId, String state, Instant at) {
        return jdbc.update("""
                INSERT INTO messaging_receipt (message_id, conversation_id, user_id, state, at)
                VALUES (?::uuid, ?::uuid, ?::uuid, ?, ?::timestamptz)
                ON CONFLICT (message_id, user_id) DO UPDATE
                   SET state = EXCLUDED.state,
                       at    = EXCLUDED.at
                 WHERE messaging_receipt.state = 'DELIVERED' AND EXCLUDED.state = 'READ'
                """,
                messageId.toString(), conversationId.toString(), userId.toString(),
                state, utc(at));
    }

    /**
     * Marks every message in a conversation up to and including a point as read by one user.
     *
     * <p>One statement for a whole page. The alternative — a receipt insert per visible message — turns opening a
     * conversation into fifty round trips, which is the difference between an instant read state and a visible
     * lag on the surface users interact with most.
     *
     * <p>Excludes the reader's own messages: you have not "read" what you sent, and inserting self-receipts would
     * double the table for no information.
     *
     * @return how many receipts were newly written or upgraded
     */
    public int markReadThrough(UUID conversationId, UUID userId, Instant joinedAt, Instant through) {
        return jdbc.update("""
                INSERT INTO messaging_receipt (message_id, conversation_id, user_id, state, at)
                SELECT m.id, m.conversation_id, ?::uuid, 'READ', ?::timestamptz
                  FROM messaging_message m
                 WHERE m.conversation_id = ?::uuid
                   AND m.created_at >= ?::timestamptz
                   AND m.created_at <= ?::timestamptz
                   AND m.sender_id <> ?::uuid
                   AND m.deleted_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM messaging_message_hidden h
                     WHERE h.conversation_id=m.conversation_id AND h.message_id=m.id AND h.user_id=?::uuid)
                ON CONFLICT (message_id, user_id) DO UPDATE
                   SET state = 'READ',
                       at    = EXCLUDED.at
                 WHERE messaging_receipt.state = 'DELIVERED'
                """,
                userId.toString(), utc(through), conversationId.toString(), utc(joinedAt), utc(through),
                userId.toString(), userId.toString());
    }

    /**
     * Who has read each of these messages.
     *
     * <p>One query for a page. Returns only {@code READ} receipts — a delivery receipt is not something the
     * product surfaces per message, and including them would make the caller filter what the index can.
     * Retained membership intervals are joined-time inclusive, left-time exclusive. Older intervals overwritten
     * on rejoin cannot be reconstructed, so an unprovable historical receipt is not projected (the row remains).
     * A reader's current hidden state is deliberately not used here: hiding after a valid read is private.
     *
     * @return message id to the set of users who have read it. Messages nobody has read are absent, not empty
     */
    public Map<UUID, Set<UUID>> readersOf(UUID conversationId, Collection<UUID> messageIds) {
        if (messageIds.isEmpty()) {
            return Map.of();
        }
        String placeholders = String.join(",", messageIds.stream().map(id -> "?::uuid").toList());
        List<Object> args = new java.util.ArrayList<>();
        args.add(conversationId.toString());
        messageIds.forEach(id -> args.add(id.toString()));

        Map<UUID, Set<UUID>> byMessage = new HashMap<>();
        jdbc.query("""
                SELECT r.message_id, r.user_id FROM messaging_receipt r
                  JOIN messaging_message m ON m.conversation_id=r.conversation_id AND m.id=r.message_id
                  JOIN messaging_participant p ON p.conversation_id=r.conversation_id AND p.user_id=r.user_id
                 WHERE r.conversation_id = ?::uuid
                   AND r.state = 'READ'
                   AND r.message_id IN (%s)
                   AND m.created_at >= p.joined_at AND r.at >= p.joined_at AND r.at >= m.created_at
                   AND (p.left_at IS NULL OR (m.created_at < p.left_at AND r.at < p.left_at))
                """.formatted(placeholders),
                rs -> {
                    UUID messageId = UUID.fromString(rs.getString("message_id"));
                    UUID userId = UUID.fromString(rs.getString("user_id"));
                    byMessage.computeIfAbsent(messageId, key -> new HashSet<>()).add(userId);
                },
                args.toArray());
        return byMessage;
    }

    /** Exact durable READ proof for current realtime delivery, not a listing of other readers. */
    public boolean hasCurrentVisibleRead(UUID conversationId, UUID messageId, UUID readerId, UUID viewerId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (
                    SELECT 1 FROM messaging_receipt r
                    JOIN messaging_message m ON m.conversation_id=r.conversation_id AND m.id=r.message_id
                    JOIN messaging_participant reader ON reader.conversation_id=r.conversation_id
                        AND reader.user_id=r.user_id
                    JOIN messaging_participant viewer ON viewer.conversation_id=r.conversation_id
                        AND viewer.user_id=?::uuid
                    WHERE r.conversation_id=?::uuid AND r.message_id=?::uuid AND r.user_id=?::uuid
                      AND r.state='READ' AND m.deleted_at IS NULL AND m.sender_id<>r.user_id
                      AND reader.left_at IS NULL AND viewer.left_at IS NULL
                      AND m.created_at>=reader.joined_at AND m.created_at>=viewer.joined_at
                      AND r.at>=reader.joined_at AND r.at>=m.created_at
                      AND NOT EXISTS (SELECT 1 FROM messaging_message_hidden h
                           WHERE h.conversation_id=m.conversation_id AND h.message_id=m.id
                             AND h.user_id=viewer.user_id)
                )
                """,Boolean.class,viewerId,conversationId,messageId,readerId));
    }

    /** Removes every receipt this account left. For the erasure participant. */
    public int deleteByUser(UUID userId) {
        return jdbc.update("DELETE FROM messaging_receipt WHERE user_id = ?::uuid", userId.toString());
    }

    /** Removes every receipt in a conversation. For the erasure participant's direct-conversation sweep. */
    public int deleteByConversation(UUID conversationId) {
        return jdbc.update("DELETE FROM messaging_receipt WHERE conversation_id = ?::uuid",
                conversationId.toString());
    }

    public static String delivered() {
        return DELIVERED;
    }

    public static String read() {
        return READ;
    }

    /**
     * {@code Instant} is not in the JDBC type map.
     *
     * <p>Binding one directly throws or, worse on some drivers, silently converts through the JVM default zone.
     * {@link Timestamp} would also work and is worse: it has no offset, so the value's meaning depends on the
     * session time zone.
     */
    private static OffsetDateTime utc(Instant instant) {
        return instant.atOffset(ZoneOffset.UTC);
    }
}
