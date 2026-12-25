package com.nexora.messaging.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Per-user "delete for me".
 *
 * <p>Distinct from an unsend, and the distinction is load-bearing. An unsend
 * ({@code messaging_message.deleted_at}) removes a message for everyone and clears its body. A row here hides one
 * message from one participant and is invisible to every other participant — their copy is untouched, because it
 * is theirs.
 *
 * <p>This table exists because the schema originally implied otherwise: {@code messaging_message.deleted_scope}
 * permits {@code 'SELF'}, but that column sits on the row every participant reads, so writing {@code SELF} there
 * would have hidden the message from all of them. A user tapping "delete for me" and silently removing the message
 * from the other person's history is the kind of bug that looks like it worked. See {@code V1015}.
 *
 * <p>Plain JDBC: insert-and-query only, no updates, and partitioned to match {@code messaging_message} — an
 * entity's update and delete machinery would be dead weight, the same reasoning {@code AuditWriter} records.
 */
@Repository
public class HiddenMessageStore {

    private final JdbcTemplate jdbc;

    public HiddenMessageStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Hides one message from one user.
     *
     * <p>Idempotent. A retried request is a no-op rather than a duplicate-key failure, because hiding twice means
     * the same thing as hiding once and the client has no way to know its first attempt landed.
     */
    /** @return 1 when newly hidden, 0 when it already was (the insert is {@code DO NOTHING} on conflict) */
    public int hide(UUID conversationId, UUID messageId, UUID userId, Instant at) {
        return jdbc.update("""
                INSERT INTO messaging_message_hidden (conversation_id, message_id, user_id, hidden_at)
                VALUES (?::uuid, ?::uuid, ?::uuid, ?::timestamptz)
                ON CONFLICT (conversation_id, message_id, user_id) DO NOTHING
                """,
                conversationId.toString(), messageId.toString(), userId.toString(),
                at.atOffset(ZoneOffset.UTC));
    }

    /**
     * Which messages this user has hidden in this conversation.
     *
     * <p>Loaded once per history page and applied in memory rather than joined into the history query. The join
     * would be partition-local and correct, but it would also make the page size unpredictable: filtering
     * server-side means a requested 50 can return 47, and the client cannot tell that from reaching the end of the
     * conversation. Fetching the hidden set separately lets the page stay a fixed size with the hidden rows
     * dropped and the cursor still derived from what was actually scanned.
     *
     * <p>Bounded: a user who has hidden tens of thousands of messages in one conversation would otherwise load all
     * of them. Past the bound the page may include a message they hid, which is a visible bug — but a far smaller
     * one than an unbounded read on a history page, and the bound is high enough that reaching it means something
     * else is wrong.
     */
    public Set<UUID> hiddenIn(UUID conversationId, UUID userId, int limit) {
        Set<UUID> hidden = new HashSet<>();
        jdbc.query("""
                SELECT message_id FROM messaging_message_hidden
                 WHERE conversation_id = ?::uuid AND user_id = ?::uuid
                 LIMIT ?
                """,
                rs -> {
                    hidden.add(UUID.fromString(rs.getString("message_id")));
                },
                conversationId.toString(), userId.toString(), limit);
        return hidden;
    }

    /** One partition-scoped message key. A message id alone is not a database key. */
    public record MessageKey(UUID conversationId, UUID messageId) {
    }

    /**
     * Which exact messages in a bounded projection the viewer has hidden.
     *
     * <p>Unlike a capped scan of all history markers, this cannot omit the marker for a candidate
     * that actually appears in this page. The inbox uses it across its bounded set of tails in one
     * query; history and reply previews use it for the individual reply/page keys. SQL placeholders
     * are derived only from the number of keys, never from a client string.
     */
    public Set<MessageKey> hiddenAmong(UUID userId, Collection<MessageKey> candidates) {
        Set<MessageKey> unique = new LinkedHashSet<>(candidates);
        if (unique.isEmpty()) {
            return Set.of();
        }
        String values = String.join(", ", Collections.nCopies(unique.size(), "(?::uuid, ?::uuid)"));
        List<Object> parameters = new ArrayList<>(unique.size() * 2 + 1);
        for (MessageKey key : unique) {
            parameters.add(key.conversationId().toString());
            parameters.add(key.messageId().toString());
        }
        parameters.add(userId.toString());
        List<MessageKey> hidden = jdbc.query("""
                SELECT h.conversation_id, h.message_id
                FROM (VALUES %s) AS candidate(conversation_id, message_id)
                JOIN messaging_message_hidden h
                  ON h.conversation_id = candidate.conversation_id
                 AND h.message_id = candidate.message_id
                WHERE h.user_id = ?::uuid
                """.formatted(values),
                (rs, row) -> new MessageKey(UUID.fromString(rs.getString("conversation_id")),
                        UUID.fromString(rs.getString("message_id"))),
                parameters.toArray());
        return Set.copyOf(hidden);
    }

    public int deleteByUser(UUID userId) {
        return jdbc.update("DELETE FROM messaging_message_hidden WHERE user_id = ?::uuid",
                userId.toString());
    }

    public int deleteByConversation(UUID conversationId) {
        return jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id = ?::uuid",
                conversationId.toString());
    }

    /** Unused today; kept symmetrical with {@link #hide} so a future "undo" has somewhere to go. */
    static OffsetDateTime utc(Instant instant) {
        return instant.atOffset(ZoneOffset.UTC);
    }
}
