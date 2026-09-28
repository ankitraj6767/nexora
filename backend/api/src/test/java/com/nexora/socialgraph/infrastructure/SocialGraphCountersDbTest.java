package com.nexora.socialgraph.infrastructure;

import com.nexora.platform.id.Uuid7;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The counter store, the V1053 backfill, reconciliation and the interaction-limit table against real SQL (V1053 and
 * V1054 applied to a throwaway PostgreSQL). Runs only with {@code NEXORA_TEST_PG_URL} set; see
 * {@link ThrowawayPostgres}.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("socialgraph: counters, reconciliation and interaction limits (PostgreSQL)")
class SocialGraphCountersDbTest {

    private JdbcTemplate jdbc;
    private GraphCounterStore counters;

    private final UUID a = Uuid7.generate();
    private final UUID b = Uuid7.generate();
    private final UUID c = Uuid7.generate();
    private final UUID d = Uuid7.generate();

    @BeforeEach
    void clean() {
        jdbc = ThrowawayPostgres.jdbc();
        jdbc.execute("TRUNCATE socialgraph_follow, socialgraph_friendship, socialgraph_counter, "
                     + "socialgraph_counter_drift, socialgraph_interaction_limit");
        counters = new GraphCounterStore(jdbc);
    }

    private void follow(UUID follower, UUID followee, String state) {
        jdbc.update("INSERT INTO socialgraph_follow (id, follower_id, followee_id, state) VALUES (?, ?, ?, ?)",
                Uuid7.generate(), follower, followee, state);
    }

    private void friends(UUID one, UUID other) {
        // Canonical order is PostgreSQL's uuid order, so let PostgreSQL decide it.
        jdbc.update("INSERT INTO socialgraph_friendship (id, user_a_id, user_b_id) "
                    + "VALUES (?, LEAST(?::uuid, ?::uuid), GREATEST(?::uuid, ?::uuid))",
                Uuid7.generate(), one, other, one, other);
    }

    @Nested
    @DisplayName("transactional adjustments")
    class Adjustments {

        @Test
        @DisplayName("a follow moves both sides; an unfollow moves them back; a friendship moves both friend counts")
        void pairs() {
            counters.followActivated(a, b);
            counters.followActivated(c, b);
            assertThat(counters.read(b)).isEqualTo(new GraphCounterStore.Counters(2, 0, 0));
            assertThat(counters.read(a)).isEqualTo(new GraphCounterStore.Counters(0, 1, 0));

            counters.followDeactivated(a, b);
            assertThat(counters.read(b).followers()).isEqualTo(1);
            assertThat(counters.read(a).following()).isZero();

            counters.friendshipFormed(a, b);
            assertThat(counters.read(a).friends()).isEqualTo(1);
            assertThat(counters.read(b).friends()).isEqualTo(1);
            counters.friendshipEnded(b, a);
            assertThat(counters.read(a).friends()).isZero();
        }

        @Test
        @DisplayName("a decrement clamps at zero instead of failing the user's unfollow, and creates no row")
        void clampsAndDoesNotInvent() {
            counters.followDeactivated(a, b);
            assertThat(counters.read(b)).isEqualTo(GraphCounterStore.Counters.ZERO);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM socialgraph_counter", Integer.class)).isZero();

            counters.followActivated(a, b);
            counters.followDeactivated(a, b);
            counters.followDeactivated(a, b);
            assertThat(counters.read(b).followers()).isZero();
        }
    }

    @Nested
    @DisplayName("account erasure")
    class Erasure {

        @Test
        @DisplayName("decrements every counterparty from the rows actually deleted, and a retry changes nothing")
        void idempotentDecrement() {
            follow(a, b, "ACTIVE");
            counters.followActivated(a, b);
            follow(c, a, "ACTIVE");
            counters.followActivated(c, a);
            follow(a, d, "PENDING");
            friends(a, c);
            counters.friendshipFormed(a, c);

            assertThat(counters.eraseFollowEdges(a)).isEqualTo(3);
            assertThat(counters.eraseFriendships(a)).isEqualTo(1);

            assertThat(counters.read(b)).isEqualTo(GraphCounterStore.Counters.ZERO);
            assertThat(counters.read(c)).isEqualTo(GraphCounterStore.Counters.ZERO);
            assertThat(counters.read(d)).isEqualTo(GraphCounterStore.Counters.ZERO);

            // The saga retries. Nothing left to delete, so nothing is decremented a second time.
            counters.followActivated(Uuid7.generate(), b);
            assertThat(counters.eraseFollowEdges(a)).isZero();
            assertThat(counters.eraseFriendships(a)).isZero();
            assertThat(counters.read(b).followers()).isEqualTo(1);
        }
    }

    @Nested
    @DisplayName("reconciliation")
    class Reconciliation {

        @Test
        @DisplayName("finds a missing row and a wrong row, records each finding once, and repair converges")
        void reportsThenRepairs() {
            follow(a, b, "ACTIVE");          // b has no counter row at all
            counters.followActivated(c, d);  // correct for c and d? no edge exists: drift on both
            List<GraphCounterStore.Check> slice = counters.slice(null, 100);

            GraphCounterStore.Check forB = slice.stream().filter(ch -> ch.userId().equals(b)).findFirst().orElseThrow();
            assertThat(forB.hasRow()).isFalse();
            assertThat(forB.drifted()).isTrue();
            assertThat(forB.actual().followers()).isEqualTo(1);
            assertThat(slice.stream().filter(GraphCounterStore.Check::drifted).map(GraphCounterStore.Check::userId))
                    .containsExactlyInAnyOrder(a, b, c, d);

            assertThat(counters.recordDrift(Uuid7.generate(), b, "follower_count", 0, 1)).isTrue();
            assertThat(counters.recordDrift(Uuid7.generate(), b, "follower_count", 0, 1))
                    .as("the same open finding is not recorded twice").isFalse();

            counters.repair(b);
            counters.repair(c);
            assertThat(counters.read(b).followers()).isEqualTo(1);
            assertThat(counters.read(c).following()).isZero();
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM socialgraph_counter_drift WHERE user_id = ? AND corrected_at IS NULL",
                    Integer.class, b)).isZero();

            assertThat(counters.slice(null, 100).stream()
                    .filter(ch -> ch.userId().equals(b) || ch.userId().equals(c))
                    .noneMatch(GraphCounterStore.Check::drifted)).isTrue();
        }

        @Test
        @DisplayName("the keyset cursor pages past the ids already examined")
        void pages() {
            follow(a, b, "ACTIVE");
            follow(c, d, "ACTIVE");
            List<GraphCounterStore.Check> first = counters.slice(null, 2);
            assertThat(first).hasSize(2);
            List<GraphCounterStore.Check> rest = counters.slice(first.get(1).userId(), 10);
            assertThat(rest).hasSize(2).noneMatch(ch -> first.stream().anyMatch(f -> f.userId().equals(ch.userId())));
        }
    }

    @Nested
    @DisplayName("V1053 backfill")
    class Backfill {

        @Test
        @DisplayName("recomputes every counter from the edges, zeroing stale rows")
        void recompute() throws Exception {
            follow(a, b, "ACTIVE");
            follow(c, b, "ACTIVE");
            follow(d, b, "PENDING");
            friends(a, c);
            jdbc.update("INSERT INTO socialgraph_counter (user_id, follower_count, following_count, friend_count) "
                        + "VALUES (?, 7, 7, 7)", d);

            jdbc.execute(Files.readString(migration("V1053__socialgraph_counter_backfill.sql")));

            assertThat(counters.read(b)).isEqualTo(new GraphCounterStore.Counters(2, 0, 0));
            assertThat(counters.read(a)).isEqualTo(new GraphCounterStore.Counters(0, 1, 1));
            assertThat(counters.read(c)).isEqualTo(new GraphCounterStore.Counters(0, 1, 1));
            assertThat(counters.read(d)).isEqualTo(GraphCounterStore.Counters.ZERO);
        }

        private Path migration(String name) {
            Path dir = Path.of("").toAbsolutePath();
            while (dir != null && !Files.isDirectory(dir.resolve("database/migrations"))) {
                dir = dir.getParent();
            }
            return dir.resolve("database/migrations").resolve(name);
        }
    }

    @Nested
    @DisplayName("interaction limits (V1054)")
    class Limits {

        private final InteractionLimitStore store = new InteractionLimitStore(ThrowawayPostgres.jdbc());

        @Test
        @DisplayName("upsert replaces, reads honour expiry, and the batch read returns only active owners")
        void lifecycle() {
            Instant now = Instant.now();
            store.upsert(new InteractionLimitStore.Row(a, now, now.plus(Duration.ofDays(7)),
                    true, false, true, true, false));
            store.upsert(new InteractionLimitStore.Row(a, now, now.plus(Duration.ofDays(3)),
                    false, true, false, false, true));
            InteractionLimitStore.Row row = store.findActive(a, now).orElseThrow();
            assertThat(row.messages()).isTrue();
            assertThat(row.comments()).isFalse();
            assertThat(row.recentFollowers()).isTrue();

            jdbc.update("INSERT INTO socialgraph_interaction_limit (user_id, enabled_at, expires_at) VALUES (?, ?, ?)",
                    b, Timestamp.from(now.minus(Duration.ofDays(3))), Timestamp.from(now.minus(Duration.ofHours(1))));
            assertThat(store.findActive(b, now)).as("expired").isEmpty();
            assertThat(store.findActiveAmong(List.of(a, b, c), now)).extracting(InteractionLimitStore.Row::userId)
                    .containsExactly(a);

            assertThat(store.delete(a)).isEqualTo(1);
            assertThat(store.findActive(a, now)).isEmpty();
        }

        @Test
        @DisplayName("the database refuses a limit longer than 28 days, or one that limits nothing")
        void constraints() {
            Instant now = Instant.now();
            assertThatThrownBy(() -> store.upsert(new InteractionLimitStore.Row(a, now, now.plus(Duration.ofDays(29)),
                    true, true, true, true, true))).isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> store.upsert(new InteractionLimitStore.Row(a, now, now.plus(Duration.ofDays(1)),
                    false, false, false, true, true))).isInstanceOf(DataIntegrityViolationException.class);
            assertThatThrownBy(() -> store.upsert(new InteractionLimitStore.Row(a, now, now.plus(Duration.ofDays(1)),
                    true, true, true, false, false))).isInstanceOf(DataIntegrityViolationException.class);
        }
    }
}
