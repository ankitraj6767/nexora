package com.nexora.communities.infrastructure;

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
class CommunitiesAccountExportDbTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-26T00:00:00Z");

    @Test
    void exportsOnlyTheSubjectsOwnCommunityParticipationAndNeverSilentInviteDecisionsOrPrivateNotes() {
        JdbcTemplate jdbc = ThrowawayPostgres.jdbc();
        TableExporter tables = new TableExporter(jdbc);
        CommunitiesAccountExport participant = new CommunitiesAccountExport(tables);
        assertThat(participant.participantName()).isEqualTo("communities");
        assertThat(participant.disclosedColumns()).containsOnlyKeys("communities_community", "communities_membership",
                "communities_join_request", "communities_invite", "communities_announcement", "communities_ban",
                "communities_moderation_log");
        participant.disclosedColumns().forEach(tables::assertColumnsExist);

        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(status -> {
            UUID subject = UUID.randomUUID();
            UUID other = UUID.randomUUID();
            UUID another = UUID.randomUUID();
            UUID groupOwned = UUID.randomUUID();
            UUID groupOther = UUID.randomUUID();
            UUID safetyCase = UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO communities_community (id, slug, name, description, owner_id, quarantine_case_id,
                                                       quarantined_at)
                    VALUES (?, ?, 'Owned', 'own community description', ?, ?, ?)
                    """, groupOwned, slug(groupOwned), subject, safetyCase, NOW);
            jdbc.update("""
                    INSERT INTO communities_community (id, slug, name, description, owner_id)
                    VALUES (?, ?, 'Another', 'other-owned-description', ?)
                    """, groupOther, slug(groupOther), other);

            jdbc.update("""
                    INSERT INTO communities_membership (community_id, user_id, community_role, status, joined_at)
                    VALUES (?, ?, 'OWNER', 'ACTIVE', ?)
                    """, groupOwned, subject, NOW);
            jdbc.update("""
                    INSERT INTO communities_membership (community_id, user_id, community_role, status,
                                                       joined_at, left_at, invited_by)
                    VALUES (?, ?, 'MEMBER', 'LEFT', ?, ?, ?)
                    """, groupOther, subject, NOW.plusSeconds(1), NOW.plusSeconds(2), other);
            jdbc.update("""
                    INSERT INTO communities_membership (community_id, user_id, community_role, joined_at)
                    VALUES (?, ?, 'MEMBER', ?)
                    """, groupOwned, other, NOW);

            UUID ownRequest = UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO communities_join_request (id, community_id, user_id, message, state,
                                                         decided_by, created_at, decided_at)
                    VALUES (?, ?, ?, 'my application', 'DENIED', ?, ?, ?)
                    """, ownRequest, groupOther, subject, other, NOW, NOW.plusSeconds(1));
            jdbc.update("""
                    INSERT INTO communities_join_request (id, community_id, user_id, message, created_at)
                    VALUES (?, ?, ?, 'another application secret', ?)
                    """, UUID.randomUUID(), groupOwned, another, NOW);

            UUID sent = UUID.randomUUID(), received = UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO communities_invite (id, community_id, inviter_id, invitee_id, state, created_at, decided_at)
                    VALUES (?, ?, ?, ?, 'DECLINED', ?, ?)
                    """, sent, groupOwned, subject, another, NOW, NOW.plusSeconds(50));
            jdbc.update("""
                    INSERT INTO communities_invite (id, community_id, inviter_id, invitee_id, state, created_at, decided_at)
                    VALUES (?, ?, ?, ?, 'ACCEPTED', ?, ?)
                    """, received, groupOther, other, subject, NOW, NOW.plusSeconds(5));
            jdbc.update("""
                    INSERT INTO communities_invite (id, community_id, inviter_id, invitee_id, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """, UUID.randomUUID(), groupOther, other, another, NOW);

            UUID ownAnnouncement = UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO communities_announcement (id, community_id, body, created_by, created_at)
                    VALUES (?, ?, 'my notice', ?, ?)
                    """, ownAnnouncement, groupOwned, subject, NOW);
            jdbc.update("""
                    INSERT INTO communities_announcement (id, community_id, body, created_by, created_at)
                    VALUES (?, ?, 'other announcement secret', ?, ?)
                    """, UUID.randomUUID(), groupOwned, other, NOW);

            jdbc.update("""
                    INSERT INTO communities_ban (community_id, user_id, reason, banned_by, created_at, expires_at)
                    VALUES (?, ?, 'private ban note', ?, ?, ?)
                    """, groupOther, subject, other, NOW, NOW.plusDays(1));
            jdbc.update("""
                    INSERT INTO communities_ban (community_id, user_id, reason, banned_by, created_at)
                    VALUES (?, ?, 'another ban note', ?, ?)
                    """, groupOwned, another, subject, NOW);

            UUID ownAction = UUID.randomUUID();
            jdbc.update("""
                    INSERT INTO communities_moderation_log
                    (id, community_id, actor_id, action, target_type, target_id, reason, created_at)
                    VALUES (?, ?, ?, 'MEMBER_BANNED', 'MEMBER', ?, 'internal moderation note', ?)
                    """, ownAction, groupOwned, subject, another, NOW);
            jdbc.update("""
                    INSERT INTO communities_moderation_log
                    (id, community_id, actor_id, action, target_type, target_id, reason, created_at)
                    VALUES (?, ?, ?, 'MEMBER_BANNED', 'MEMBER', ?, 'other moderation note', ?)
                    """, UUID.randomUUID(), groupOther, other, subject, NOW);

            Capture capture = new Capture();
            participant.export(subject, capture);
            assertThat(capture.rows).containsOnlyKeys("communities_owned", "communities_memberships",
                    "communities_join_requests", "communities_invites_sent", "communities_invites_received",
                    "communities_announcements", "communities_bans_on_account", "communities_moderation_actions");
            assertThat(capture.rows.get("communities_owned")).singleElement().satisfies(row -> {
                assertThat(row).containsEntry("id", groupOwned).containsEntry("description", "own community description");
                assertThat(row).doesNotContainKeys("owner_id", "quarantine_case_id", "search_vector");
            });
            assertThat(capture.rows.get("communities_memberships")).hasSize(2).allSatisfy(row ->
                    assertThat(row).doesNotContainKeys("user_id", "invited_by"));
            assertThat(capture.rows.get("communities_memberships")).extracting(row -> row.get("community_id"))
                    .containsExactly(groupOwned, groupOther);
            assertThat(capture.rows.get("communities_memberships")).extracting(row -> row.get("status"))
                    .containsExactly("ACTIVE", "LEFT");
            assertThat(capture.rows.get("communities_join_requests")).singleElement().satisfies(row -> {
                assertThat(row).containsEntry("id", ownRequest).containsEntry("message", "my application")
                        .containsEntry("state", "DENIED");
                assertThat(row).doesNotContainKeys("decided_by", "user_id");
            });
            assertThat(capture.rows.get("communities_invites_sent")).singleElement().satisfies(row -> {
                assertThat(row).containsOnlyKeys("id", "community_id", "created_at").containsEntry("id", sent);
                assertThat(row).doesNotContainKeys("state", "decided_at", "invitee_id", "inviter_id");
            });
            assertThat(capture.rows.get("communities_invites_received")).singleElement().satisfies(row -> {
                assertThat(row).containsEntry("id", received).containsEntry("state", "ACCEPTED")
                        .containsKey("decided_at");
                assertThat(row).doesNotContainKeys("inviter_id", "invitee_id");
            });
            assertThat(capture.rows.get("communities_announcements")).singleElement().satisfies(row ->
                    assertThat(row).containsEntry("id", ownAnnouncement).containsEntry("body", "my notice"));
            assertThat(capture.rows.get("communities_bans_on_account")).singleElement().satisfies(row -> {
                assertThat(row).containsOnlyKeys("community_id", "created_at", "expires_at")
                        .containsEntry("community_id", groupOther);
                assertThat(row).doesNotContainKeys("banned_by", "reason", "user_id");
            });
            assertThat(capture.rows.get("communities_moderation_actions")).singleElement().satisfies(row -> {
                assertThat(row).containsEntry("id", ownAction).containsEntry("action", "MEMBER_BANNED");
                assertThat(row).doesNotContainKeys("actor_id", "target_id", "reason");
            });

            assertThat(capture.rows.toString())
                    .doesNotContain(other.toString(), another.toString(), safetyCase.toString(),
                            "another application secret", "other-owned-description", "other announcement secret",
                            "private ban note", "another ban note", "internal moderation note", "other moderation note",
                            "DECLINED");
            assertThat(capture.omissions).hasSize(4).anySatisfy(reason ->
                    assertThat(reason).contains("Declined invitations").contains("silent"));

            Capture empty = new Capture();
            participant.export(UUID.randomUUID(), empty);
            assertThat(empty.rows).hasSize(8).allSatisfy((name, rows) -> assertThat(rows).isEmpty());
            status.setRollbackOnly();
        });
    }

    private static String slug(UUID id) {
        return "synthetic-export-" + id.toString().substring(0, 8);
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
