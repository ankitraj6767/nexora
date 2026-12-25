package com.nexora.admin.infrastructure;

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
class AdminAccountExportDbTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-26T00:00:00Z");


    @Test
    void exportsOnlySubjectOwnedDismissalsAndStaffHistory() {
        JdbcTemplate jdbc = ThrowawayPostgres.jdbc();
        TableExporter tables = new TableExporter(jdbc);
        AdminAccountExport participant = new AdminAccountExport(tables);
        assertThat(participant.participantName()).isEqualTo("admin");
        participant.disclosedColumns().forEach(tables::assertColumnsExist);

        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(status -> {
            UUID subject = UUID.randomUUID(), other = UUID.randomUUID(), staff = UUID.randomUUID();
            UUID ownAnnouncement = UUID.randomUUID(), foreignAnnouncement = UUID.randomUUID();
            jdbc.update("INSERT INTO admin_announcement (id,title,body,created_by) VALUES (?, 'own', 'notice', ?)",
                    ownAnnouncement, staff);
            jdbc.update("INSERT INTO admin_announcement (id,title,body,created_by) VALUES (?, 'foreign', 'private notice', ?)",
                    foreignAnnouncement, staff);
            jdbc.update("INSERT INTO admin_announcement_dismissal VALUES (?, ?, ?)", ownAnnouncement, subject, NOW);
            jdbc.update("INSERT INTO admin_announcement_dismissal VALUES (?, ?, ?)", foreignAnnouncement, other, NOW);

            invite(jdbc, subject, staff, "MODERATOR", 1);
            invite(jdbc, other, subject, "SUPPORT", 2);
            disable(jdbc, subject, staff, 4);
            disable(jdbc, other, subject, 91);

            Capture capture = new Capture();
            participant.export(subject, capture);
            assertThat(capture.rows).containsOnlyKeys("admin_announcement_dismissals",
                    "admin_staff_invitations_accepted", "admin_staff_disablement_history");
            assertThat(capture.rows.get("admin_announcement_dismissals")).singleElement().satisfies(row ->
                    assertThat(row).containsOnlyKeys("announcement_id", "dismissed_at")
                            .containsEntry("announcement_id", ownAnnouncement));
            assertThat(capture.rows.get("admin_staff_invitations_accepted")).singleElement().satisfies(row ->
                    assertThat(row).containsOnlyKeys("role", "grant_expires_at", "created_at", "accepted_at")
                            .containsEntry("role", "MODERATOR"));
            assertThat(capture.rows.get("admin_staff_disablement_history")).singleElement().satisfies(row ->
                    assertThat(row).containsOnlyKeys("disabled_at", "lifted_at", "sessions_revoked")
                            .containsEntry("sessions_revoked", 4));
            assertThat(capture.rows.toString()).doesNotContain(other.toString(), staff.toString(),
                    foreignAnnouncement.toString(), "private invite note", "private disable note", "SUPPORT");
            assertThat(capture.omissions).hasSize(2);

            Capture empty = new Capture();
            participant.export(UUID.randomUUID(), empty);
            assertThat(empty.rows).hasSize(3).allSatisfy((name, rows) -> assertThat(rows).isEmpty());
            status.setRollbackOnly();
        });
    }

    private static void invite(JdbcTemplate jdbc, UUID subject, UUID inviter, String role, int marker) {
        jdbc.update("""
                INSERT INTO admin_staff_invitation
                   (id,email_hash,email_hint,role,token_hash,invited_by,justification,status,
                    created_at,expires_at,accepted_at,accepted_user_id)
                VALUES (?, ?, 'private hint', ?, ?, ?, 'private invite note', 'ACCEPTED', ?, ?, ?, ?)
                """, UUID.randomUUID(), new byte[]{(byte) marker}, role, new byte[]{(byte) marker},
                inviter, NOW, NOW.plusDays(1), NOW, subject);
    }

    private static void disable(JdbcTemplate jdbc, UUID subject, UUID actor, int sessions) {
        jdbc.update("""
                INSERT INTO admin_staff_disablement
                    (id,user_id,disabled_by,reason,disabled_at,sessions_revoked)
                VALUES (?, ?, ?, 'private disable note', ?, ?)
                """, UUID.randomUUID(), subject, actor, NOW, sessions);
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
