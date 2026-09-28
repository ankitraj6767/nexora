package com.nexora.analytics.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.infrastructure.ActorKeyLinkStore;
import com.nexora.analytics.infrastructure.AnalyticsAccountErasure;
import com.nexora.analytics.infrastructure.AnalyticsEventStore;
import com.nexora.analytics.infrastructure.AnalyticsMetricStore;
import com.nexora.platform.config.SecretString;
import com.nexora.platform.id.Uuid7;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Salt rotation, the linkage and the new metrics against real SQL (V1051 applied to a throwaway PostgreSQL).
 *
 * <p>Runs only with {@code NEXORA_TEST_PG_URL} set; see {@link ThrowawayPostgres}.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("analytics: salt rotation and derived metrics (PostgreSQL)")
class AnalyticsSaltRotationDbTest {

    private static final LocalDate DAY1 = LocalDate.of(2026, 3, 10);
    private static final LocalDate DAY2 = DAY1.plusDays(1);

    private static final AnalyticsSaltProperties ROTATED = new AnalyticsSaltProperties(
            List.of(new AnalyticsSaltProperties.Salt(2,
                    SecretString.of("unit_test_only_analytics_salt_v2_32_bytes_"))), 2);

    private JdbcTemplate jdbc;
    private AnalyticsEventStore events;
    private ActorKeyLinkStore links;

    private final ActorKeyDeriver legacy = new ActorKeyDeriver(PropertiesFixture.defaults());
    private final ActorKeyDeriver rotated = new ActorKeyDeriver(PropertiesFixture.defaults(), ROTATED);

    @BeforeEach
    void clean() {
        jdbc = ThrowawayPostgres.jdbc();
        jdbc.execute("TRUNCATE analytics_event, analytics_actor_key_link, analytics_daily_metric");
        events = new AnalyticsEventStore(jdbc, new ObjectMapper());
        links = new ActorKeyLinkStore(jdbc);
    }

    // ------------------------------------------------------------------ helpers

    private void emit(ActorKeyDeriver deriver, UUID user, AnalyticsEventName name, Instant at,
                      Map<String, Object> properties) {
        ActorKeyDeriver.ActorKey key = deriver.derive(user);
        events.append(List.of(new AnalyticsEventStore.Row(Uuid7.generate(), name.wireName(), 1, at, at,
                key.key(), key.version(), null, null, "test", Map.of(), properties)));
    }

    private void emit(ActorKeyDeriver deriver, UUID user, AnalyticsEventName name, Instant at) {
        emit(deriver, user, name, at, null);
    }

    private static Instant at(LocalDate day, int hour) {
        return day.atStartOfDay(ZoneOffset.UTC).toInstant().plus(Duration.ofHours(hour));
    }

    private static Instant start(LocalDate day) {
        return day.atStartOfDay(ZoneOffset.UTC).toInstant();
    }

    /** Ingest under the rotated config, linking first exactly as {@code EventIngestService} does. */
    private void emitAfterRotation(UUID user, AnalyticsEventName name, Instant at, Map<String, Object> props) {
        new ActorKeyLinker(rotated, links).ensureLinked(user);
        emit(rotated, user, name, at, props);
    }

    // ------------------------------------------------------------------ rotation

    @Nested
    @DisplayName("across a rotation")
    class Rotation {

        @Test
        @DisplayName("salt_version is recorded on every row")
        void recordsVersion() {
            UUID a = Uuid7.generate();
            emit(legacy, a, AnalyticsEventName.APP_OPENED, at(DAY1, 9));
            emitAfterRotation(a, AnalyticsEventName.APP_OPENED, at(DAY2, 9), null);

            assertThat(jdbc.queryForList("SELECT salt_version FROM analytics_event ORDER BY occurred_at",
                    Short.class)).containsExactly((short) 1, (short) 2);
        }

        @Test
        @DisplayName("a person seen before and after the rotation is one actor in WAU, not two")
        void noDoubleCount() {
            UUID returning = Uuid7.generate();
            UUID goneQuiet = Uuid7.generate();
            emit(legacy, returning, AnalyticsEventName.APP_OPENED, at(DAY1, 9));
            emit(legacy, goneQuiet, AnalyticsEventName.APP_OPENED, at(DAY1, 10));
            emitAfterRotation(returning, AnalyticsEventName.APP_OPENED, at(DAY2, 9), null);

            AnalyticsMetricStore store = new AnalyticsMetricStore(jdbc, ROTATED);
            assertThat(store.distinctActors(start(DAY1), start(DAY2.plusDays(1)))).isEqualTo(2);

            // The control: without the link the same rows are three actors, which is the inflation V1051 prevents.
            jdbc.execute("TRUNCATE analytics_actor_key_link");
            assertThat(store.distinctActors(start(DAY1), start(DAY2.plusDays(1)))).isEqualTo(3);
        }

        @Test
        @DisplayName("a registration cohort before the rotation retains a return after it")
        void cohortSurvivesRotation() {
            UUID user = Uuid7.generate();
            emit(legacy, user, AnalyticsEventName.REGISTRATION_COMPLETED, at(DAY1, 9));
            emitAfterRotation(user, AnalyticsEventName.APP_OPENED, at(DAY2, 9), null);

            AnalyticsMetricStore store = new AnalyticsMetricStore(jdbc, ROTATED);
            assertThat(store.cohortSize(DAY1)).isEqualTo(1);
            assertThat(store.cohortRetained(DAY1, 1)).isEqualTo(1);
        }

        @Test
        @DisplayName("the link is written once per account and holds only HMACs")
        void linkWrittenOnce() {
            UUID user = Uuid7.generate();
            ActorKeyLinker linker = new ActorKeyLinker(rotated, links);
            assertThat(linker.ensureLinked(user)).isEqualTo(1);
            assertThat(new ActorKeyLinker(rotated, links).ensureLinked(user)).isZero();

            Map<String, Object> row = jdbc.queryForMap("SELECT * FROM analytics_actor_key_link");
            assertThat(row.get("old_key")).isEqualTo(rotated.deriveUnder(1, user).key());
            assertThat(row.get("new_key")).isEqualTo(rotated.deriveUnder(2, user).key());
            assertThat(row.values()).noneMatch(value -> user.toString().equals(String.valueOf(value)));
        }

        @Test
        @DisplayName("outside a window nothing is linked")
        void noWindowNoLink() {
            assertThat(new ActorKeyLinker(legacy, links).ensureLinked(Uuid7.generate())).isZero();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM analytics_actor_key_link", Long.class)).isZero();
        }
    }

    // ------------------------------------------------------------------ erasure

    @Nested
    @DisplayName("erasure")
    class Erasure {

        @Test
        @DisplayName("removes rows under every configured version and the link")
        void everyVersion() {
            UUID user = Uuid7.generate();
            UUID other = Uuid7.generate();
            emit(legacy, user, AnalyticsEventName.APP_OPENED, at(DAY1, 9));
            emit(legacy, other, AnalyticsEventName.APP_OPENED, at(DAY1, 9));
            emitAfterRotation(user, AnalyticsEventName.APP_OPENED, at(DAY2, 9), null);

            var result = new AnalyticsAccountErasure(rotated, events, links, jdbc).erase(user);

            assertThat(result.rowsRemoved()).isEqualTo(3); // two events + one link
            assertThat(jdbc.queryForObject("SELECT count(*) FROM analytics_event", Long.class)).isEqualTo(1);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM analytics_actor_key_link", Long.class)).isZero();
        }

        @Test
        @DisplayName("still reaches pre-rotation rows through the link once the old salt is gone")
        void throughTheLink() {
            UUID user = Uuid7.generate();
            emit(legacy, user, AnalyticsEventName.APP_OPENED, at(DAY1, 9));
            emitAfterRotation(user, AnalyticsEventName.APP_OPENED, at(DAY2, 9), null);

            // v2 only: the legacy salt is still required config, so model "v1 dropped" as a deriver whose v1 is a
            // different salt — its v1 key matches nothing, and only the link can find the old row.
            var props = PropertiesFixture.defaults();
            var secrets = new com.nexora.platform.config.NexoraProperties.Secrets(
                    props.secrets().contactLookupPepper(), props.secrets().pseudonymisationKey(),
                    props.secrets().dataEncryptionKey(), SecretString.of("a_different_legacy_salt_32_bytes_long__"));
            ActorKeyDeriver withoutOldSalt = new ActorKeyDeriver(withSecrets(props, secrets), ROTATED);

            new AnalyticsAccountErasure(withoutOldSalt, events, links, jdbc).erase(user);

            assertThat(jdbc.queryForObject("SELECT count(*) FROM analytics_event", Long.class)).isZero();
        }
    }

    // ------------------------------------------------------------------ derived metrics

    @Nested
    @DisplayName("derived metrics")
    class Metrics {

        @Test
        @DisplayName("activation: every step within 7 days of the account's own registration")
        void activation() {
            AnalyticsMetricStore store = new AnalyticsMetricStore(jdbc, AnalyticsSaltProperties.legacyOnly());
            UUID activated = Uuid7.generate();
            UUID twoConnections = Uuid7.generate();
            UUID tooLate = Uuid7.generate();
            UUID registeredOnly = Uuid7.generate();
            for (UUID user : List.of(activated, twoConnections, tooLate, registeredOnly)) {
                emit(legacy, user, AnalyticsEventName.REGISTRATION_COMPLETED, at(DAY1, 8));
            }
            for (UUID user : List.of(activated, twoConnections, tooLate)) {
                emit(legacy, user, AnalyticsEventName.ONBOARDING_COMPLETED, at(DAY1, 9));
            }
            // activated: three distinct targets (one repeated follow does not count twice) and a post on day 6.
            UUID t1 = Uuid7.generate();
            emit(legacy, activated, AnalyticsEventName.FOLLOW_CREATED, at(DAY1, 10), Map.of("targetUserId", t1.toString()));
            emit(legacy, activated, AnalyticsEventName.FOLLOW_CREATED, at(DAY1, 11), Map.of("targetUserId", t1.toString()));
            emit(legacy, activated, AnalyticsEventName.FOLLOW_CREATED, at(DAY2, 10),
                    Map.of("targetUserId", Uuid7.generate().toString()));
            emit(legacy, activated, AnalyticsEventName.FRIEND_REQUEST_ACCEPTED, at(DAY2, 11),
                    Map.of("targetUserId", Uuid7.generate().toString()));
            emit(legacy, activated, AnalyticsEventName.POST_CREATED, at(DAY1.plusDays(6), 10));
            // twoConnections: posts, but only two distinct connections.
            emit(legacy, twoConnections, AnalyticsEventName.FOLLOW_CREATED, at(DAY1, 10), Map.of("targetUserId", t1.toString()));
            emit(legacy, twoConnections, AnalyticsEventName.FOLLOW_CREATED, at(DAY1, 11),
                    Map.of("targetUserId", Uuid7.generate().toString()));
            emit(legacy, twoConnections, AnalyticsEventName.COMMENT_CREATED, at(DAY2, 9));
            // tooLate: three connections, but the comment is 7 days and 1 hour after registration.
            for (int i = 0; i < 3; i++) {
                emit(legacy, tooLate, AnalyticsEventName.FOLLOW_CREATED, at(DAY1, 12 + i),
                        Map.of("targetUserId", Uuid7.generate().toString()));
            }
            emit(legacy, tooLate, AnalyticsEventName.COMMENT_CREATED, at(DAY1.plusDays(7), 9));

            AnalyticsMetricStore.ActivationFunnel funnel = store.activationFunnel(DAY1);

            assertThat(funnel).isEqualTo(new AnalyticsMetricStore.ActivationFunnel(4, 3, 2, 1));
        }

        @Test
        @DisplayName("activation joins across a salt rotation inside the window")
        void activationAcrossRotation() {
            UUID user = Uuid7.generate();
            emit(legacy, user, AnalyticsEventName.REGISTRATION_COMPLETED, at(DAY1, 8));
            emit(legacy, user, AnalyticsEventName.ONBOARDING_COMPLETED, at(DAY1, 9));
            for (int i = 0; i < 3; i++) {
                emitAfterRotation(user, AnalyticsEventName.FOLLOW_CREATED, at(DAY2, 9 + i),
                        Map.of("targetUserId", Uuid7.generate().toString()));
            }
            emitAfterRotation(user, AnalyticsEventName.POST_CREATED, at(DAY2, 15), null);

            assertThat(new AnalyticsMetricStore(jdbc, ROTATED).activationFunnel(DAY1).activated()).isEqualTo(1);
        }

        @Test
        @DisplayName("feed CTR counts feed-origin opens under either property name")
        void feedCtr() {
            AnalyticsMetricStore store = new AnalyticsMetricStore(jdbc, AnalyticsSaltProperties.legacyOnly());
            UUID a = Uuid7.generate();
            UUID b = Uuid7.generate();
            for (int i = 0; i < 4; i++) {
                emit(legacy, a, AnalyticsEventName.POST_IMPRESSION, at(DAY1, 9));
            }
            emit(legacy, b, AnalyticsEventName.POST_IMPRESSION, at(DAY1, 9));
            emit(legacy, a, AnalyticsEventName.POST_OPENED, at(DAY1, 10), Map.of("from", "feed"));
            emit(legacy, b, AnalyticsEventName.POST_OPENED, at(DAY1, 10), Map.of("source", "FEED"));
            emit(legacy, b, AnalyticsEventName.POST_OPENED, at(DAY1, 10), Map.of("from", "profile"));

            assertThat(store.feedClickThrough(start(DAY1), start(DAY2)))
                    .isEqualTo(new AnalyticsMetricStore.FeedClickThrough(5, 2, 2));
        }

        @Test
        @DisplayName("time spent sums valid session durations and excludes malformed or over-long ones")
        void sessionTime() {
            AnalyticsMetricStore store = new AnalyticsMetricStore(jdbc, AnalyticsSaltProperties.legacyOnly());
            UUID a = Uuid7.generate();
            UUID b = Uuid7.generate();
            emit(legacy, a, AnalyticsEventName.SESSION_ENDED, at(DAY1, 9), Map.of("durationMs", 600_000));
            emit(legacy, a, AnalyticsEventName.SESSION_ENDED, at(DAY1, 12), Map.of("durationMs", 300_000));
            emit(legacy, b, AnalyticsEventName.SESSION_ENDED, at(DAY1, 9), Map.of("durationMs", 120_000));
            emit(legacy, b, AnalyticsEventName.SESSION_ENDED, at(DAY1, 10), Map.of("durationMs", "soon"));
            emit(legacy, b, AnalyticsEventName.SESSION_ENDED, at(DAY1, 11),
                    Map.of("durationMs", AnalyticsMetricStore.MAX_SESSION_MS + 1));

            assertThat(store.sessionTime(start(DAY1), start(DAY2)))
                    .isEqualTo(new AnalyticsMetricStore.SessionTime(1_020_000, 3, 2, 2));
        }
    }

    private static com.nexora.platform.config.NexoraProperties withSecrets(
            com.nexora.platform.config.NexoraProperties p,
            com.nexora.platform.config.NexoraProperties.Secrets secrets) {
        // Records are immutable; rebuild with every component except secrets copied across by reflection so this
        // test does not have to track NexoraProperties' arity.
        try {
            var components = com.nexora.platform.config.NexoraProperties.class.getRecordComponents();
            Object[] values = new Object[components.length];
            Class<?>[] types = new Class<?>[components.length];
            for (int i = 0; i < components.length; i++) {
                types[i] = components[i].getType();
                values[i] = components[i].getType() == com.nexora.platform.config.NexoraProperties.Secrets.class
                        ? secrets : components[i].getAccessor().invoke(p);
            }
            return com.nexora.platform.config.NexoraProperties.class.getDeclaredConstructor(types)
                    .newInstance(values);
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException(e);
        }
    }
}
