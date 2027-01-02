package com.nexora.comments.domain;

import com.nexora.comments.infrastructure.CommentControlRepository;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.comments.web.CommentController;
import com.nexora.comments.web.CommentController.CommentControlsResponse;
import com.nexora.comments.web.CommentController.UpdateControlsRequest;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/** Ordinary concurrent sparse edits of the same account's comment preferences; no content operations. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommentControlsSparseDbTest {
    private static final UpdateControlsRequest AUDIENCE = new UpdateControlsRequest(PrivacyLevel.FRIENDS, null, null);
    private static final UpdateControlsRequest KEYWORDS = new UpdateControlsRequest(null, null,
            new String[]{" Alpha ", "alpha", "BETA", " "});

    @Test void existingAudienceThenKeywordsRetainsBoth() throws Exception { race(true, AUDIENCE, KEYWORDS); }
    @Test void existingKeywordsThenAudienceRetainsBoth() throws Exception { race(true, KEYWORDS, AUDIENCE); }
    @Test void newAudienceThenKeywordsRetainsBoth() throws Exception { race(false, AUDIENCE, KEYWORDS); }
    @Test void newKeywordsThenAudienceRetainsBoth() throws Exception { race(false, KEYWORDS, AUDIENCE); }

    private static void race(boolean existing, UpdateControlsRequest first, UpdateControlsRequest second) throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            String hold = existing ? "FOLLOWERS" : "NO_ONE";
            if (existing) f.seed(f.owner);
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var secondStarted = new CountDownLatch(1);
            var secondPid = new AtomicInteger();
            var a = pool.submit(() -> f.tx.execute(s -> {
                var receipt = f.patch(f.owner, first);
                f.em.flush();
                held.countDown();
                await(release);
                return receipt;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var b = pool.submit(() -> f.tx.execute(s -> {
                    secondPid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                    secondStarted.countDown();
                    return f.patch(f.owner, second);
                }));
                assertThat(secondStarted.await(20, TimeUnit.SECONDS)).isTrue();
                f.awaitLock(secondPid.get());
                release.countDown();
                var earlier = a.get(30, TimeUnit.SECONDS);
                var later = b.get(30, TimeUnit.SECONDS);
                assertThat(earlier.holdForReviewFrom()).isEqualTo(hold);
                assertMerged(later, hold);
                assertMerged(f.read(f.owner), hold);
            } finally {
                release.countDown();
            }
        }
    }

    @Test void independentOwnerDoesNotWaitOnDifferentPreferenceRow() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.seed(f.owner);
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var a = pool.submit(() -> f.tx.execute(s -> {
                var saved = f.patch(f.owner, AUDIENCE);
                f.em.flush();
                held.countDown();
                await(release);
                return saved;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var b = pool.submit(() -> f.tx.execute(s -> f.patch(f.other, KEYWORDS)));
                assertThat(b.get(15, TimeUnit.SECONDS).blockedKeywords()).containsExactly("alpha", "beta");
                release.countDown();
                assertThat(a.get(30, TimeUnit.SECONDS).whoCanComment()).isEqualTo("FRIENDS");
                assertThat(f.read(f.other).whoCanComment()).isEqualTo("EVERYONE");
                assertThat(f.read(f.owner).blockedKeywords()).isEmpty();
            } finally {
                release.countDown();
            }
        }
    }

    @Test void rollbackAndSequentialSparseNormalisationRemainExact() {
        try (var f = new Fixture()) {
            assertThat(f.read(f.owner).whoCanComment()).isEqualTo("EVERYONE");
            assertThat(f.count(f.owner)).isZero(); // Merely reading defaults does not create a row.
            f.tx.executeWithoutResult(s -> {
                f.patch(f.owner, AUDIENCE);
                f.em.flush();
                s.setRollbackOnly();
            });
            assertThat(f.count(f.owner)).isZero();
            f.tx.execute(s -> f.patch(f.owner, KEYWORDS));
            f.tx.execute(s -> f.patch(f.owner, AUDIENCE));
            assertMerged(f.read(f.owner), "NO_ONE");
            f.tx.executeWithoutResult(s -> {
                f.patch(f.owner, new UpdateControlsRequest(null, PrivacyLevel.FOLLOWERS, new String[0]));
                f.em.flush();
                s.setRollbackOnly();
            });
            assertMerged(f.read(f.owner), "NO_ONE");
            var clear = f.tx.execute(s -> f.patch(f.owner, new UpdateControlsRequest(null, null, new String[0])));
            assertThat(clear.blockedKeywords()).isEmpty();
            assertThat(f.read(f.owner).whoCanComment()).isEqualTo("FRIENDS");
            assertThat(f.read(f.owner).blockedKeywords()).isEmpty();
        }
    }

    private static void assertMerged(CommentControlsResponse result, String hold) {
        assertThat(result.whoCanComment()).isEqualTo("FRIENDS");
        assertThat(result.holdForReviewFrom()).isEqualTo(hold);
        assertThat(result.blockedKeywords()).containsExactly("alpha", "beta");
    }

    private static void await(CountDownLatch latch) {
        try { if (!latch.await(25, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout"); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID(), other = UUID.randomUUID();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final CommentController controller;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommentControlEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var controls = new JpaRepositoryFactory(em).getRepository(CommentControlRepository.class);
            var clock = Clock.fixed(Instant.parse("2027-01-02T11:00:00Z"), ZoneOffset.UTC);
            var props = PropertiesFixture.defaults();
            controller = new CommentController(new CommentService(mock(CommentRepository.class), controls,
                    mock(PostAccess.class), mock(PrivacyDecisionService.class), mock(CommentReaderGate.class),
                    mock(AccountDirectory.class), mock(ViewerReactions.class), mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), clock, props, mock(EffectiveLimits.class),
                    new SignedCursor(props, clock), mock(LinkGuard.class), mock(InteractionLimits.class),
                    mock(MutedKeywords.class)));
        }

        void seed(UUID user) {
            jdbc.update("INSERT INTO comments_control(user_id,hold_for_review_from) VALUES (?,'FOLLOWERS')", user);
        }

        long count(UUID user) {
            return jdbc.queryForObject("SELECT count(*) FROM comments_control WHERE user_id=?", Long.class, user);
        }

        CommentControlsResponse patch(UUID user, UpdateControlsRequest request) {
            CurrentPrincipal.set(principal(user));
            try { return controller.updateControls(request); }
            finally { CurrentPrincipal.clear(); }
        }

        CommentControlsResponse read(UUID user) {
            return tx.execute(s -> {
                CurrentPrincipal.set(principal(user));
                try { return controller.controls(); }
                finally { CurrentPrincipal.clear(); }
            });
        }

        void awaitLock(int pid) throws InterruptedException {
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
            while (System.nanoTime() < deadline) {
                if (Boolean.TRUE.equals(jdbc.queryForObject("""
                        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=? AND wait_event_type='Lock')
                        """, Boolean.class, pid))) return;
                Thread.sleep(25);
            }
            throw new AssertionError("fixture did not reach committed-row lock wait");
        }

        @Override public void close() {
            jdbc.update("DELETE FROM comments_control WHERE user_id IN (?,?)", owner, other);
            emf.close();
        }
    }
}
