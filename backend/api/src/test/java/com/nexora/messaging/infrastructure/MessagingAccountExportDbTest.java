package com.nexora.messaging.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** Real synthetic PostgreSQL export, including partition-scoped message references and retained intervals. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MessagingAccountExportDbTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-26T00:00:00Z");

    @Test
    void exportRetainsOwnPreleaveHistoryButNotPostleaveOrPrejoinContentOrPrivateReferences() {
        JdbcTemplate jdbc = ThrowawayPostgres.jdbc();
        TableExporter tableExporter = new TableExporter(jdbc);
        MessagingAccountExport participant = new MessagingAccountExport(tableExporter);
        participant.disclosedColumns().forEach(tableExporter::assertColumnsExist);

        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(status -> {
            UUID subject = UUID.randomUUID();
            UUID other = UUID.randomUUID();
            UUID stranger = UUID.randomUUID();
            UUID departed = group(jdbc, other, "group title changed after departure");
            UUID rejoined = group(jdbc, subject, "current group");
            UUID foreign = group(jdbc, stranger, "unrelated group title");
            membership(jdbc, departed, subject, NOW.plusSeconds(5), NOW.plusSeconds(20));
            membership(jdbc, rejoined, subject, NOW.plusSeconds(40), null);
            membership(jdbc, departed, other, NOW, null);
            membership(jdbc, foreign, stranger, NOW, null);

            jdbc.update("UPDATE messaging_conversation SET last_message_at=?, message_count=? WHERE id=?",
                    NOW.plusSeconds(21), 999, departed);
            UUID prejoin = message(jdbc, departed, other, "prejoin secret", null, null, null,
                    NOW.plusSeconds(2), null, null);
            UUID allowedMedia = UUID.randomUUID();
            UUID historical = message(jdbc, departed, other, "legitimate before leave", null, null, allowedMedia,
                    NOW.plusSeconds(6), null, null);
            attach(jdbc, departed, historical, allowedMedia);
            UUID hiddenMedia = UUID.randomUUID();
            UUID hidden = message(jdbc, departed, other, "hidden secret", null, null, hiddenMedia,
                    NOW.plusSeconds(7), null, null);
            attach(jdbc, departed, hidden, hiddenMedia);
            jdbc.update("""
                    INSERT INTO messaging_message_hidden (conversation_id, message_id, user_id, hidden_at)
                    VALUES (?, ?, ?, ?)
                    """, departed, hidden, subject, NOW.plusSeconds(7));

            UUID replyPre = message(jdbc, departed, subject, "visible reply one", prejoin, null, null,
                    NOW.plusSeconds(8), null, null);
            UUID replyHidden = message(jdbc, departed, subject, "visible reply two", hidden, null, null,
                    NOW.plusSeconds(9), null, null);
            UUID replyValid = message(jdbc, departed, other, "visible reply three", historical, null, null,
                    NOW.plusSeconds(10), null, null);
            UUID foreignSource = message(jdbc, foreign, stranger, "foreign body secret", null, null, null,
                    NOW.plusSeconds(1), null, null);
            UUID forwardedMedia = UUID.randomUUID();
            UUID forwarded = message(jdbc, departed, other, "forwarded visible content", null, foreignSource,
                    forwardedMedia, NOW.plusSeconds(11), null, null);
            attach(jdbc, departed, forwarded, forwardedMedia);
            UUID editedMedia = UUID.randomUUID();
            UUID editedAfter = message(jdbc, departed, other, "postleave edited secret", null, null, editedMedia,
                    NOW.plusSeconds(12), NOW.plusSeconds(22), null);
            attach(jdbc, departed, editedAfter, editedMedia);
            UUID unsentAfter = message(jdbc, departed, other, null, null, null, null,
                    NOW.plusSeconds(13), null, NOW.plusSeconds(23));
            UUID unsentMedia = UUID.randomUUID();
            attach(jdbc, departed, unsentAfter, unsentMedia);
            UUID unsentWithin = message(jdbc, departed, other, null, null, null, null,
                    NOW.plusSeconds(14), null, NOW.plusSeconds(15));
            UUID withdrawnMedia = UUID.randomUUID();
            attach(jdbc, departed, unsentWithin, withdrawnMedia);
            UUID replyForeign = message(jdbc, departed, subject, "visible reply to foreign id", foreignSource,
                    null, null, NOW.plusSeconds(16), null, null);
            UUID ownMessage = message(jdbc, departed, subject, "my preleave content", null, null, null,
                    NOW.plusSeconds(17), null, null);

            UUID atLeave = message(jdbc, departed, other, "leave boundary secret", null, null, null,
                    NOW.plusSeconds(20), null, null);
            UUID lateMedia = UUID.randomUUID();
            UUID afterLeave = message(jdbc, departed, other, "after leave secret", null, null, lateMedia,
                    NOW.plusSeconds(21), null, null);
            attach(jdbc, departed, afterLeave, lateMedia);
            UUID beforeRejoin = message(jdbc, rejoined, other, "old rejoin secret", null, null, null,
                    NOW.plusSeconds(30), null, null);
            UUID afterRejoin = message(jdbc, rejoined, other, "new visible content", null, null, null,
                    NOW.plusSeconds(41), null, null);
            jdbc.update("UPDATE messaging_message SET reaction_count=3 WHERE conversation_id=? AND id=?",
                    rejoined, afterRejoin);

            UUID outgoingConversation = direct(jdbc, subject, other);
            UUID incomingConversation = direct(jdbc, stranger, subject);
            UUID unrelatedConversation = direct(jdbc, other, stranger);
            UUID outgoing = request(jdbc, outgoingConversation, subject, other, "DECLINED");
            UUID incoming = request(jdbc, incomingConversation, stranger, subject, "DECLINED");
            UUID unrelatedRequest = request(jdbc, unrelatedConversation, other, stranger, "DECLINED");

            Capture capture = new Capture();
            participant.export(subject, capture);
            assertThat(capture.rows).containsOnlyKeys("messaging_conversations", "messaging_your_membership",
                    "messaging_messages", "messaging_message_attachments", "messaging_message_requests");

            Map<UUID, Map<String, Object>> conversations = byId(capture.rows.get("messaging_conversations"));
            assertThat(conversations).containsOnlyKeys(departed, rejoined);
            assertThat(conversations.get(departed)).containsEntry("title", null).containsEntry("created_by", null);
            assertThat(((Number) conversations.get(departed).get("message_count")).longValue()).isEqualTo(10L);
            assertThat(instant(conversations.get(departed).get("last_message_at")))
                    .isEqualTo(NOW.plusSeconds(17).toInstant());
            assertThat(conversations.get(rejoined)).containsEntry("title", "current group")
                    .containsEntry("created_by", subject);
            assertThat(((Number) conversations.get(rejoined).get("message_count")).longValue()).isEqualTo(1L);

            Map<UUID, Map<String, Object>> messages = byId(capture.rows.get("messaging_messages"));
            assertThat(messages).containsOnlyKeys(historical, replyPre, replyHidden, replyValid, forwarded,
                    editedAfter, unsentAfter, unsentWithin, replyForeign, ownMessage, afterRejoin);
            assertThat(messages.get(historical)).containsEntry("body", "legitimate before leave")
                    .containsEntry("media_asset_id", allowedMedia).containsEntry("reaction_count", null);
            assertThat(messages.get(replyPre)).containsEntry("reply_to_message_id", null);
            assertThat(messages.get(replyHidden)).containsEntry("reply_to_message_id", null);
            assertThat(messages.get(replyForeign)).containsEntry("reply_to_message_id", null);
            assertThat(messages.get(replyValid)).containsEntry("reply_to_message_id", historical);
            assertThat(messages.get(forwarded)).containsEntry("forwarded_from_message_id", null)
                    .containsEntry("forwarded", true).containsEntry("media_asset_id", forwardedMedia);
            assertThat(messages.get(editedAfter)).containsEntry("body", null)
                    .containsEntry("media_asset_id", null).containsEntry("edited_at", null);
            assertThat(messages.get(unsentAfter)).containsEntry("body", null).containsEntry("deleted_at", null)
                    .containsEntry("deleted_scope", null);
            assertThat(messages.get(unsentWithin)).containsEntry("body", null)
                    .containsEntry("deleted_scope", "EVERYONE");
            assertThat(instant(messages.get(unsentWithin).get("deleted_at"))).isEqualTo(NOW.plusSeconds(15).toInstant());
            assertThat(messages.get(ownMessage)).containsEntry("body", "my preleave content");
            assertThat(messages.get(afterRejoin)).containsEntry("body", "new visible content")
                    .containsEntry("reaction_count", 3);

            assertThat(capture.rows.get("messaging_message_attachments")).hasSize(2)
                    .extracting(row -> row.get("message_id")).containsExactly(historical, forwarded);

            Map<UUID, Map<String, Object>> requestRows = byId(capture.rows.get("messaging_message_requests"));
            assertThat(requestRows).containsOnlyKeys(outgoing, incoming);
            assertThat(requestRows.get(outgoing)).containsEntry("state", null).containsEntry("decided_at", null);
            assertThat(requestRows.get(incoming)).containsEntry("state", "DECLINED");
            assertThat(instant(requestRows.get(incoming).get("decided_at"))).isEqualTo(NOW.plusSeconds(80).toInstant());

            assertThat(capture.rows.toString()).doesNotContain(
                    prejoin.toString(), hidden.toString(), foreignSource.toString(), afterLeave.toString(),
                    atLeave.toString(), beforeRejoin.toString(), unrelatedRequest.toString(), hiddenMedia.toString(),
                    lateMedia.toString(), editedMedia.toString(), unsentMedia.toString(), withdrawnMedia.toString(),
                    "prejoin secret", "hidden secret", "foreign body secret", "after leave secret",
                    "leave boundary secret", "old rejoin secret", "postleave edited secret",
                    "group title changed after departure", "unrelated group title");
            assertThat(capture.omissions).anySatisfy(omission -> assertThat(omission).contains("decline").contains("silent"));
            status.setRollbackOnly();
        });
    }

    private static UUID group(JdbcTemplate jdbc, UUID creator, String title) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO messaging_conversation (id, type, title, created_by, created_at)
                VALUES (?, 'GROUP', ?, ?, ?)
                """, id, title, creator, NOW);
        return id;
    }

    private static UUID direct(JdbcTemplate jdbc, UUID a, UUID b) {
        UUID id = UUID.randomUUID();
        String key = a.toString().compareTo(b.toString()) < 0 ? a + ":" + b : b + ":" + a;
        jdbc.update("""
                INSERT INTO messaging_conversation (id, type, direct_key, created_by, created_at)
                VALUES (?, 'DIRECT', ?, ?, ?)
                """, id, key, a, NOW);
        return id;
    }

    private static void membership(JdbcTemplate jdbc, UUID conversation, UUID user,
                                   OffsetDateTime joined, OffsetDateTime left) {
        jdbc.update("""
                INSERT INTO messaging_participant (conversation_id, user_id, joined_at, left_at)
                VALUES (?, ?, ?, ?)
                """, conversation, user, joined, left);
    }

    private static UUID message(JdbcTemplate jdbc, UUID conversation, UUID sender, String body, UUID reply,
                                UUID forwarded, UUID media, OffsetDateTime created, OffsetDateTime edited,
                                OffsetDateTime deleted) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO messaging_message
                (id, conversation_id, sender_id, kind, body, reply_to_message_id, forwarded_from_message_id,
                 media_asset_id, created_at, edited_at, deleted_at, deleted_scope)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, id, conversation, sender, media == null ? "TEXT" : "IMAGE", body, reply, forwarded, media,
                created, edited, deleted, deleted == null ? null : "EVERYONE");
        return id;
    }

    private static void attach(JdbcTemplate jdbc, UUID conversation, UUID message, UUID media) {
        jdbc.update("""
                INSERT INTO messaging_message_attachment (conversation_id, message_id, position, media_asset_id)
                VALUES (?, ?, 0, ?)
                """, conversation, message, media);
    }

    private static UUID request(JdbcTemplate jdbc, UUID conversation, UUID sender, UUID recipient, String state) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO messaging_request (id, conversation_id, requester_id, recipient_id, state, created_at, decided_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """, id, conversation, sender, recipient, state, NOW.plusSeconds(70), NOW.plusSeconds(80));
        return id;
    }

    private static Map<UUID, Map<String, Object>> byId(List<Map<String, Object>> rows) {
        Map<UUID, Map<String, Object>> map = new LinkedHashMap<>();
        for (var row : rows) {
            map.put((UUID) row.get("id"), row);
        }
        return map;
    }

    private static Instant instant(Object value) {
        if (value instanceof Timestamp timestamp) {
            return timestamp.toInstant();
        }
        if (value instanceof OffsetDateTime timestamp) {
            return timestamp.toInstant();
        }
        if (value instanceof Instant timestamp) {
            return timestamp;
        }
        throw new AssertionError("Expected a timestamp");
    }

    private static final class Capture implements AccountExport.Sink {
        final Map<String, List<Map<String, Object>>> rows = new LinkedHashMap<>();
        final List<String> omissions = new ArrayList<>();
        @Override public AccountExport.Dataset dataset(String name, String title, String description) {
            List<Map<String, Object>> list = new ArrayList<>();
            rows.put(name, list);
            return new AccountExport.Dataset() {
                @Override public void row(Map<String, ?> row) { list.add(new LinkedHashMap<>(row)); }
                @Override public long rowCount() { return list.size(); }
            };
        }
        @Override public void omit(String what, String why) { omissions.add(what + ": " + why); }
    }
}
