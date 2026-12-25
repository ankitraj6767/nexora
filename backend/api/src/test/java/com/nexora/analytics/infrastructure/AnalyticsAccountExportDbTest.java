package com.nexora.analytics.infrastructure;

import com.nexora.analytics.domain.ActorKeyDeriver;
import com.nexora.analytics.domain.AnalyticsSaltProperties;
import com.nexora.platform.account.AccountExport;
import com.nexora.platform.config.SecretString;
import com.nexora.testing.PropertiesFixture;
import com.fasterxml.jackson.databind.ObjectMapper;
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
class AnalyticsAccountExportDbTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-26T00:00:00Z");



    @Test
    void summaryUsesOnlyRetainedSubjectCategoriesAcrossConfiguredAndLinkedVersions() {
        JdbcTemplate jdbc = ThrowawayPostgres.jdbc();
        ActorKeyDeriver legacy = new ActorKeyDeriver(PropertiesFixture.defaults());
        ActorKeyDeriver rotated = new ActorKeyDeriver(PropertiesFixture.defaults(), new AnalyticsSaltProperties(
                List.of(new AnalyticsSaltProperties.Salt(2,
                        SecretString.of("unit_test_only_analytics_summary_salt_v2_32_bytes_"))), 2));
        AnalyticsAccountExport participant = new AnalyticsAccountExport(rotated, jdbc);
        participant.disclosedColumns().forEach(new TableExporter(jdbc)::assertColumnsExist);

        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(status -> {
            UUID subject = UUID.randomUUID(), other = UUID.randomUUID();
            ActorKeyDeriver.ActorKey current = rotated.derive(subject);
            ActorKeyDeriver.ActorKey previous = legacy.derive(subject);
            byte[] retired = java.util.Arrays.copyOf(new byte[]{7, 1, 9, 2, 5}, 32);
            byte[] foreignRetired = java.util.Arrays.copyOf(new byte[]{8, 2, 0, 3, 6}, 32);
            byte[] unlinked = java.util.Arrays.copyOf(new byte[]{9, 3, 1, 4, 7}, 32);
            ActorKeyLinkStore links = new ActorKeyLinkStore(jdbc);
            links.link(99, retired, current.version(), current.key());
            ActorKeyDeriver.ActorKey otherKey = rotated.derive(other);
            links.link(99, foreignRetired, otherKey.version(), otherKey.key());
            AnalyticsEventStore store = new AnalyticsEventStore(jdbc, new ObjectMapper());

            emit(store, current.version(), current.key(), "app_opened");
            emit(store, current.version(), current.key(), "app_opened"); // category, not a count
            emit(store, previous.version(), previous.key(), "screen_viewed");
            emit(store, 99, retired, "session_started");
            emit(store, 99, foreignRetired, "login_completed");
            emit(store, 99, unlinked, "registration_completed");
            emit(store, otherKey.version(), otherKey.key(), "error_shown");
            emit(store, 98, current.key(), "verification_completed"); // same bytes, wrong version
            emit(store, 1, null, "login_failed"); // anonymous, not attributable to the subject
            emit(store, current.version(), current.key(), "unregistered_private_payload");

            Capture capture = new Capture();
            participant.export(subject, capture);
            assertThat(capture.rows).containsOnlyKeys("analytics_summary");
            assertThat(capture.rows.get("analytics_summary")).allSatisfy(row ->
                    assertThat(row).containsOnlyKeys("name"));
            assertThat(capture.rows.get("analytics_summary")).extracting(row -> row.get("name"))
                    .containsExactly("app_opened", "screen_viewed", "session_started");
            assertThat(capture.omissions).hasSize(2).anySatisfy(reason -> assertThat(reason).contains("expired"));

            // Once retained records age out, no historical category is reconstructed from the linkage.
            jdbc.update("DELETE FROM analytics_event WHERE salt_version = ? AND actor_key = ?",
                    (short) previous.version(), previous.key());
            jdbc.update("DELETE FROM analytics_event WHERE salt_version = ? AND actor_key = ?",
                    (short) 99, retired);
            Capture afterExpiry = new Capture();
            participant.export(subject, afterExpiry);
            assertThat(afterExpiry.rows.get("analytics_summary")).extracting(row -> row.get("name"))
                    .containsExactly("app_opened");
            Capture empty = new Capture();
            participant.export(UUID.randomUUID(), empty);
            assertThat(empty.rows.get("analytics_summary")).isEmpty();
            status.setRollbackOnly();
        });
    }

    private static void emit(AnalyticsEventStore store, int version, byte[] key, String name) {
        store.append(List.of(new AnalyticsEventStore.Row(UUID.randomUUID(), name, 1, NOW.toInstant(),
                NOW.toInstant(), key, version, key == null ? "synthetic-anonymous" : null,
                UUID.randomUUID(), "private-correlation", Map.of("private", "context"),
                Map.of("private", "property"))));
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
