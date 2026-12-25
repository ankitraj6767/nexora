package com.nexora.events.infrastructure;

import com.nexora.platform.account.AccountExport;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** Actual registered table allowlists and cross-owner reads against disposable migrated PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventsAccountExportDbTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-26T00:00:00Z");



    @Test
    void exportsOwnCohostRolesAndSentIssuanceWithoutOtherParticipantsOrResponses() {
        JdbcTemplate jdbc = ThrowawayPostgres.jdbc();
        TableExporter tables = new TableExporter(jdbc);
        EventsAccountExport participant = new EventsAccountExport(tables);
        participant.disclosedColumns().forEach(tables::assertColumnsExist);

        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(status -> {
            UUID subject = UUID.randomUUID(), owner = UUID.randomUUID(), other = UUID.randomUUID();
            UUID mine = UUID.randomUUID(), foreign = UUID.randomUUID(), received = UUID.randomUUID();
            addEvent(jdbc, mine, owner);
            addEvent(jdbc, foreign, owner);
            addEvent(jdbc, received, other);
            jdbc.update("INSERT INTO events_cohost (event_id,user_id,created_at) VALUES (?, ?, ?)", mine, subject, NOW);
            jdbc.update("INSERT INTO events_cohost (event_id,user_id,created_at) VALUES (?, ?, ?)", mine, other, NOW);
            jdbc.update("INSERT INTO events_cohost (event_id,user_id,created_at) VALUES (?, ?, ?)", foreign, other, NOW);
            jdbc.update("INSERT INTO events_invite (event_id,invitee_id,inviter_id,created_at) VALUES (?, ?, ?, ?)", mine, other, subject, NOW);
            jdbc.update("INSERT INTO events_invite (event_id,invitee_id,inviter_id,created_at) VALUES (?, ?, ?, ?)", foreign, other, owner, NOW);
            jdbc.update("INSERT INTO events_invite (event_id,invitee_id,inviter_id,created_at) VALUES (?, ?, ?, ?)", received, subject, owner, NOW);
            jdbc.update("INSERT INTO events_attendee (event_id,user_id,status) VALUES (?,?,'GOING')", mine, other);

            Capture capture = new Capture();
            participant.export(subject, capture);
            assertThat(capture.rows.get("events_cohost_roles")).singleElement().satisfies(row ->
                    assertThat(row).containsOnlyKeys("event_id", "created_at").containsEntry("event_id", mine));
            assertThat(capture.rows.get("events_invitations_sent")).singleElement().satisfies(row ->
                    assertThat(row).containsOnlyKeys("event_id", "created_at").containsEntry("event_id", mine));
            assertThat(capture.rows.get("events_invitations")).singleElement().satisfies(row ->
                    assertThat(row).containsEntry("event_id", received).containsEntry("inviter_id", owner));
            assertThat(capture.rows.get("events_attendance")).isEmpty();
            assertThat(capture.rows.toString()).doesNotContain(other.toString(), foreign.toString(), "GOING");
            assertThat(capture.omissions).anySatisfy(reason ->
                    assertThat(reason).contains("Recipients").contains("attendance decisions"));

            Capture empty = new Capture();
            participant.export(UUID.randomUUID(), empty);
            assertThat(empty.rows).hasSize(6).allSatisfy((name, rows) -> assertThat(rows).isEmpty());
            status.setRollbackOnly();
        });
    }

    private static void addEvent(JdbcTemplate jdbc, UUID id, UUID host) {
        jdbc.update("INSERT INTO events_event (id,host_id,title,starts_at) VALUES (?,?,'Synthetic',?)",
                id, host, NOW);
    }

    private static final class Capture implements AccountExport.Sink {
        final Map<String, List<Map<String, Object>>> rows = new LinkedHashMap<>();
        final List<String> omissions = new ArrayList<>();

        @Override
        public AccountExport.Dataset dataset(String name, String title, String description) {
            List<Map<String, Object>> list = new ArrayList<>();
            if (rows.put(name, list) != null) {
                throw new AssertionError("duplicate dataset " + name);
            }
            return new AccountExport.Dataset() {
                @Override public void row(Map<String, ?> row) { list.add(new LinkedHashMap<>(row)); }
                @Override public long rowCount() { return list.size(); }
            };
        }

        @Override
        public void omit(String what, String why) {
            omissions.add(what + ": " + why);
        }
    }
}
