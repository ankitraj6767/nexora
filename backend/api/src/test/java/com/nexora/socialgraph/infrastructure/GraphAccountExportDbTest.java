package com.nexora.socialgraph.infrastructure;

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

/** Real migrated PostgreSQL verifies the same request has different lawful export views by role. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class GraphAccountExportDbTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-26T00:00:00Z");

    @Test
    void outgoingPendingAndDeclinedAreIndistinguishableButKnownAcceptanceAndOwnDecisionsRemain() {
        JdbcTemplate jdbc = ThrowawayPostgres.jdbc();
        TableExporter tables = new TableExporter(jdbc);
        GraphAccountExport participant = new GraphAccountExport(tables);
        participant.disclosedColumns().forEach(tables::assertColumnsExist);

        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(status -> {
            UUID subject = UUID.randomUUID();
            UUID declineRecipient = UUID.randomUUID();
            UUID pendingRecipient = UUID.randomUUID();
            UUID acceptRecipient = UUID.randomUUID();
            UUID cancelRecipient = UUID.randomUUID();
            UUID incomingSender = UUID.randomUUID();
            UUID incomingPendingSender = UUID.randomUUID();
            UUID unrelatedSender = UUID.randomUUID();
            UUID unrelatedRecipient = UUID.randomUUID();

            UUID sentDeclined = request(jdbc, subject, declineRecipient, "DECLINED", "my original note",
                    NOW, NOW.plusSeconds(10));
            UUID sentPending = request(jdbc, subject, pendingRecipient, "PENDING", "my other note",
                    NOW.plusSeconds(1), null);
            UUID sentAccepted = request(jdbc, subject, acceptRecipient, "ACCEPTED", "my accepted note",
                    NOW.plusSeconds(2), NOW.plusSeconds(20));
            UUID sentCancelled = request(jdbc, subject, cancelRecipient, "CANCELLED", "my withdrawn note",
                    NOW.plusSeconds(3), NOW.plusSeconds(21));
            UUID receivedDeclined = request(jdbc, incomingSender, subject, "DECLINED", "note sent to me",
                    NOW.plusSeconds(4), NOW.plusSeconds(22));
            UUID receivedPending = request(jdbc, incomingPendingSender, subject, "PENDING", "pending note to me",
                    NOW.plusSeconds(5), null);
            UUID unrelated = request(jdbc, unrelatedSender, unrelatedRecipient, "DECLINED", "unrelated private note",
                    NOW.plusSeconds(6), NOW.plusSeconds(23));

            Capture mine = new Capture();
            participant.export(subject, mine);
            Map<UUID, Map<String, Object>> rows = requests(mine);
            assertThat(rows).containsOnlyKeys(sentDeclined, sentPending, sentAccepted, sentCancelled,
                    receivedDeclined, receivedPending);
            assertThat(rows.get(sentDeclined)).containsEntry("state", null).containsEntry("decided_at", null)
                    .containsEntry("message", "my original note");
            assertThat(rows.get(sentPending)).containsEntry("state", null).containsEntry("decided_at", null)
                    .containsEntry("message", "my other note");
            assertThat(rows.get(sentAccepted)).containsEntry("state", "ACCEPTED");
            assertThat(instant(rows.get(sentAccepted).get("decided_at"))).isEqualTo(NOW.plusSeconds(20).toInstant());
            assertThat(rows.get(sentCancelled)).containsEntry("state", "CANCELLED");
            assertThat(instant(rows.get(sentCancelled).get("decided_at"))).isEqualTo(NOW.plusSeconds(21).toInstant());
            assertThat(rows.get(receivedDeclined)).containsEntry("state", "DECLINED")
                    .containsEntry("message", "note sent to me");
            assertThat(instant(rows.get(receivedDeclined).get("decided_at")))
                    .isEqualTo(NOW.plusSeconds(22).toInstant());
            assertThat(rows.get(receivedPending)).containsEntry("state", "PENDING")
                    .containsEntry("decided_at", null);
            assertThat(mine.rows.toString()).doesNotContain(unrelated.toString(), "unrelated private note");
            assertThat(mine.omissions).anySatisfy(text -> assertThat(text).contains("Silent decisions"));

            // The exact same declined row is visible with its decision only in the addressee's own archive.
            Capture recipient = new Capture();
            participant.export(declineRecipient, recipient);
            assertThat(requests(recipient)).containsOnlyKeys(sentDeclined);
            assertThat(requests(recipient).get(sentDeclined)).containsEntry("state", "DECLINED");
            assertThat(instant(requests(recipient).get(sentDeclined).get("decided_at")))
                    .isEqualTo(NOW.plusSeconds(10).toInstant());

            Capture empty = new Capture();
            participant.export(UUID.randomUUID(), empty);
            assertThat(requests(empty)).isEmpty();
            status.setRollbackOnly();
        });
    }

    private static UUID request(JdbcTemplate jdbc, UUID requester, UUID addressee, String state,
                                String message, OffsetDateTime created, OffsetDateTime decided) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO socialgraph_friend_request (id, requester_id, addressee_id, state, message,
                                                        created_at, decided_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """, id, requester, addressee, state, message, created, decided);
        return id;
    }

    private static Map<UUID, Map<String, Object>> requests(Capture capture) {
        Map<UUID, Map<String, Object>> rows = new LinkedHashMap<>();
        for (var row : capture.rows.get("socialgraph_friend_requests")) {
            rows.put((UUID) row.get("id"), row);
        }
        return rows;
    }

    private static Instant instant(Object value) {
        if (value instanceof Timestamp timestamp) return timestamp.toInstant();
        if (value instanceof OffsetDateTime timestamp) return timestamp.toInstant();
        if (value instanceof Instant timestamp) return timestamp;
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
