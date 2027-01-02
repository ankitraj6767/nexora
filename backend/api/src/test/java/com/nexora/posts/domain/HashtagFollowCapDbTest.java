package com.nexora.posts.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.junit.jupiter.api.Assertions.assertAll;

/** Ordinary concurrent follow choices at the existing per-account hashtag limit. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class HashtagFollowCapDbTest {
    @Test void distinctTagsAtCapOnlyOneCommits() throws Exception {
        try (var f = new Fixture()) {
            f.seed(HashtagFollowService.MAX_FOLLOWS - 1);
            assertAll("existing capacity and exact own follow receipts",
                    () -> f.race(f.first, f.second, true),
                    () -> assertThat(f.store.countFollows(f.owner.userId()))
                            .isEqualTo(HashtagFollowService.MAX_FOLLOWS),
                    () -> assertThat(f.service.summary(f.owner, f.first).following()).isTrue(),
                    () -> assertThat(f.service.summary(f.owner, f.second).following()).isFalse());
        }
    }

    @Test void sameTagAtCapRemainsIdempotent() throws Exception {
        try (var f = new Fixture()) {
            f.seed(HashtagFollowService.MAX_FOLLOWS - 1);
            f.race(f.first, f.first, false);
            assertThat(f.store.countFollows(f.owner.userId())).isEqualTo(HashtagFollowService.MAX_FOLLOWS);
            assertThat(f.service.summary(f.owner, f.first).following()).isTrue();
        }
    }

    @Test void distinctTagsBelowCapBothCommit() throws Exception {
        try (var f = new Fixture()) {
            f.seed(HashtagFollowService.MAX_FOLLOWS - 2);
            f.race(f.first, f.second, false);
            assertThat(f.store.countFollows(f.owner.userId())).isEqualTo(HashtagFollowService.MAX_FOLLOWS);
            assertThat(f.service.summary(f.owner, f.first).following()).isTrue();
            assertThat(f.service.summary(f.owner, f.second).following()).isTrue();
        }
    }

    @Test void independentOwnerCanFollowWhileFirstOwnerTransactionIsHeld() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.seed(HashtagFollowService.MAX_FOLLOWS - 1);
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var a = pool.submit(() -> f.tx.execute(s -> {
                var receipt = f.service.follow(f.owner, f.first);
                held.countDown();
                await(release);
                return receipt;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var b = pool.submit(() -> f.tx.execute(s -> f.service.follow(f.other, f.second)));
                assertThat(b.get(15, TimeUnit.SECONDS).following()).isTrue();
                release.countDown();
                assertThat(a.get(30, TimeUnit.SECONDS).following()).isTrue();
                assertThat(f.store.countFollows(f.other.userId())).isOne();
                assertThat(f.store.countFollows(f.owner.userId())).isEqualTo(HashtagFollowService.MAX_FOLLOWS);
            } finally {
                release.countDown();
            }
        }
    }

    @Test void rollbackDoesNotConsumeCapacityAndUnfollowFreesOneChoice() {
        try (var f = new Fixture()) {
            f.seed(HashtagFollowService.MAX_FOLLOWS - 1);
            f.tx.executeWithoutResult(s -> {
                assertThat(f.service.follow(f.owner, f.first).following()).isTrue();
                s.setRollbackOnly();
            });
            assertThat(f.store.countFollows(f.owner.userId())).isEqualTo(HashtagFollowService.MAX_FOLLOWS - 1);
            assertThat(f.tx.execute(s -> f.service.follow(f.owner, f.second)).following()).isTrue();
            assertThat(f.tx.execute(s -> f.service.follow(f.owner, f.second)).following()).isTrue();
            assertThatThrownBy(() -> f.tx.execute(s -> f.service.follow(f.owner, f.first)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.UNPROCESSABLE));
            assertThat(f.tx.execute(s -> f.service.unfollow(f.owner, f.second)).following()).isFalse();
            assertThat(f.tx.execute(s -> f.service.follow(f.owner, f.first)).following()).isTrue();
            assertThat(f.store.countFollows(f.owner.userId())).isEqualTo(HashtagFollowService.MAX_FOLLOWS);
        }
    }

    private static void await(CountDownLatch latch) {
        try { if (!latch.await(25, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout"); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final NexoraPrincipal owner = principal(), other = principal();
        final String prefix = "capfixture" + UUID.randomUUID().toString().replace("-", "") + "_";
        final String first = prefix + "first", second = prefix + "second";
        final JdbcTemplate jdbc = ThrowawayPostgres.jdbc();
        final TransactionTemplate tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        final HashtagStore store = new HashtagStore(jdbc);
        final Clock clock = Clock.fixed(Instant.parse("2027-01-02T11:00:00Z"), ZoneOffset.UTC);
        final HashtagFollowService service = new HashtagFollowService(store, mock(RateLimiter.class),
                new SignedCursor(PropertiesFixture.defaults(), clock), clock);

        void seed(int count) {
            tx.executeWithoutResult(s -> {
                jdbc.update("""
                        INSERT INTO posts_hashtag(tag,post_count)
                        SELECT ? || n::text, 0 FROM generate_series(1,?) n
                        """, prefix, count);
                jdbc.update("""
                        INSERT INTO posts_hashtag_follow(user_id,tag)
                        SELECT ?, ? || n::text FROM generate_series(1,?) n
                        """, owner.userId(), prefix, count);
            });
        }

        void race(String aTag, String bTag, boolean atCap) throws Exception {
            try (var pool = Executors.newFixedThreadPool(2)) {
                var held = new CountDownLatch(1);
                var release = new CountDownLatch(1);
                var started = new CountDownLatch(1);
                var secondPid = new AtomicInteger();
                var a = pool.submit(() -> tx.execute(s -> {
                    var receipt = service.follow(owner, aTag);
                    held.countDown();
                    await(release);
                    return receipt;
                }));
                try {
                    assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                    var b = pool.submit(() -> tx.execute(s -> {
                        secondPid.set(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                        started.countDown();
                        return service.follow(owner, bTag);
                    }));
                    assertThat(started.await(20, TimeUnit.SECONDS)).isTrue();
                    awaitCompletionOrLock(b, secondPid.get());
                    release.countDown();
                    assertThat(a.get(30, TimeUnit.SECONDS)).isEqualTo(new HashtagFollowService.FollowState(aTag, true));
                    if (atCap) {
                        assertThatThrownBy(() -> b.get(30, TimeUnit.SECONDS))
                                .isInstanceOfSatisfying(ExecutionException.class,
                                        e -> assertThat(e.getCause()).isInstanceOfSatisfying(NexoraException.class,
                                                n -> assertThat(n.code()).isEqualTo(ErrorCode.UNPROCESSABLE)));
                    } else {
                        assertThat(b.get(30, TimeUnit.SECONDS)).isEqualTo(new HashtagFollowService.FollowState(bTag, true));
                    }
                } finally {
                    release.countDown();
                }
            }
        }

        void awaitCompletionOrLock(Future<?> future, int pid) throws InterruptedException {
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
            while (System.nanoTime() < until) {
                if (future.isDone() || Boolean.TRUE.equals(jdbc.queryForObject("""
                        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=? AND wait_event_type='Lock')
                        """, Boolean.class, pid))) return;
                Thread.sleep(25);
            }
            throw new AssertionError("fixture did not complete or reach lock wait");
        }

        @Override public void close() {
            jdbc.update("DELETE FROM posts_hashtag_follow WHERE user_id IN (?,?)", owner.userId(), other.userId());
            jdbc.update("DELETE FROM posts_hashtag WHERE starts_with(tag,?)", prefix);
        }
    }
}
