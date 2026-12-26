package com.nexora.recommendations.domain;

import com.nexora.feed.api.FeedNegativeSignals;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.moderation.api.ReachLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.HashtagFollows;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.profiles.api.InterestProfile;
import com.nexora.recommendations.api.RecommendationDomain;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.recommendations.infrastructure.CandidateRepository;
import com.nexora.recommendations.infrastructure.ImpressionRepository;
import com.nexora.shortvideo.api.ShortVideoAccess;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.ThrowawayPostgres;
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

import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.Collectors;

import static com.nexora.recommendations.api.RecommendationDomain.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual database feedback and cache rows from synthetic owners; no actual follow, provider or user activity. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class RecommendationFeedbackDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void acceptedHistorySurvivesDurableDismissalAndStaleSiblingCacheCannotResurfaceCandidate() {
        try (var f = new Fixture()) {
            f.shown(f.owner, PEOPLE, f.target);
            f.cache(f.owner, PEOPLE, f.target);
            f.cache(f.owner, CREATORS, f.target);
            f.cache(f.owner, CREATORS, f.control);
            f.cache(f.other, CREATORS, f.target);
            f.accept(f.actor, PEOPLE, f.target);
            f.dismiss(f.actor, PEOPLE, f.target);
            f.dismiss(f.actor, PEOPLE, f.target);
            assertThat(f.outcomes(f.owner, PEOPLE, f.target)).containsExactlyInAnyOrder("ACCEPTED", "DISMISSED");
            assertThat(f.cached(f.owner, f.target)).isZero();
            assertThat(f.cached(f.other, f.target)).isOne();

            // A concurrently regenerated candidate or old cache row is still subject to authoritative readback.
            f.cache(f.owner, CREATORS, f.target);
            assertThat(f.page(f.actor, CREATORS)).extracting(RecommendationView::candidateId)
                    .containsExactly(f.control);
            assertThat(f.page(f.otherActor, CREATORS)).extracting(RecommendationView::candidateId)
                    .containsExactly(f.target);
            assertThat(f.outcomes(f.owner, CREATORS, f.target)).isEmpty();
            assertThat(f.outcomes(f.other, CREATORS, f.target)).containsExactly("SHOWN");
        }
    }

    @Test void concurrentFirstIdenticalFeedbackCreatesOneReceiptPerOwner() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.together(pool, () -> f.service.dismiss(f.actor, PEOPLE, f.target),
                    () -> f.service.dismiss(f.actor, PEOPLE, f.target));
            assertThat(f.outcomes(f.owner, PEOPLE, f.target)).containsExactly("DISMISSED");
            f.accept(f.actor, PEOPLE, f.target);
            assertThat(f.outcomes(f.owner, PEOPLE, f.target)).containsExactly("DISMISSED");
            f.together(pool, () -> f.service.accept(f.actor, PEOPLE, f.control),
                    () -> f.service.accept(f.actor, PEOPLE, f.control));
            assertThat(f.outcomes(f.owner, PEOPLE, f.control)).containsExactly("ACCEPTED");
            f.accept(f.otherActor, PEOPLE, f.target);
            assertThat(f.outcomes(f.other, PEOPLE, f.target)).containsExactly("ACCEPTED");
        }
    }

    @Test void simultaneousOppositeFeedbackPreservesFirstOutcomeAndSuppression() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.shown(f.owner, PEOPLE, f.target);
            f.together(pool, () -> f.service.accept(f.actor, PEOPLE, f.target),
                    () -> f.service.dismiss(f.actor, PEOPLE, f.target));
            assertThat(f.outcomes(f.owner, PEOPLE, f.target)).containsExactlyInAnyOrder("ACCEPTED", "DISMISSED");
            f.shown(f.owner, PEOPLE, f.control);
            f.together(pool, () -> f.service.dismiss(f.actor, PEOPLE, f.control),
                    () -> f.service.accept(f.actor, PEOPLE, f.control));
            assertThat(f.outcomes(f.owner, PEOPLE, f.control)).containsExactly("DISMISSED");
        }
    }

    @Test void exactSuppressionOutlivesHistoryScanAndReadUsesCurrentOwnerAuthorization() {
        try (var f = new Fixture()) {
            f.dismiss(f.actor, PEOPLE, f.target);
            f.jdbc.update("""
                    INSERT INTO recommendations_impression(id,user_id,domain,candidate_id,position,outcome,created_at)
                    SELECT gen_random_uuid(),?,'PEOPLE',gen_random_uuid(),0,'DISMISSED',?
                    FROM generate_series(1,510)
                    """, f.owner, java.sql.Timestamp.from(NOW.plusSeconds(1)));
            f.cache(f.owner, PEOPLE, f.target);
            f.cache(f.owner, PEOPLE, f.control);
            assertThat(f.page(f.actor, PEOPLE)).extracting(RecommendationView::candidateId)
                    .containsExactly(f.control);
            f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?", f.owner);
            assertThatThrownBy(() -> f.dismiss(f.actor, PEOPLE, f.control))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.ACCOUNT_RESTRICTED));
            assertThat(f.outcomes(f.owner, PEOPLE, f.control)).containsExactly("SHOWN");
            assertThat(f.cached(f.owner, f.control)).isOne();
        }
    }

    @Test void uncachedPostAndTopicPagesHonorOwnDurableDismissalsWithoutChangingContinuation() {
        try (var f = new Fixture()) {
            f.dismiss(f.actor, POSTS, f.target);
            f.dismiss(f.actor, TOPICS, f.target);
            var cursor = NOW.minusSeconds(20);
            var result = new PostCandidateGenerator.Result(List.of(
                    new PostCandidateGenerator.Pick(f.target, UUID.randomUUID(), NOW, 2,
                            PostRecommendationRanker.Source.GLOBAL, RecommendationView.FALLBACK_POPULAR, null),
                    new PostCandidateGenerator.Pick(f.control, UUID.randomUUID(), NOW, 1,
                            PostRecommendationRanker.Source.GLOBAL, RecommendationView.FALLBACK_POPULAR, null)),
                    cursor, false);
            when(f.postGenerator.page(any(), isNull(), eq(20))).thenReturn(result);
            var postPage = f.tx.execute(s -> f.service.posts(f.actor, null, 20));
            assertThat(postPage.items()).extracting(RecommendationView::candidateId).containsExactly(f.control);
            assertThat(postPage.nextCursor()).isEqualTo(cursor);
            assertThat(postPage.personalised()).isFalse();
            assertThat(f.outcomes(f.owner, POSTS, f.target)).containsExactly("DISMISSED");
            assertThat(f.outcomes(f.owner, POSTS, f.control)).containsExactly("SHOWN");
            verify(f.feedSignals).recordNotInterested(f.actor, f.target);

            when(f.interests.vocabulary()).thenReturn(List.of(
                    new InterestProfile.Topic(f.target, "fixture-a", "test", 1, Set.of()),
                    new InterestProfile.Topic(f.control, "fixture-b", "test", 2, Set.of())));
            assertThat(f.page(f.actor, TOPICS)).extracting(RecommendationView::candidateId)
                    .containsExactly(f.control);
            assertThat(f.page(f.otherActor, TOPICS)).extracting(RecommendationView::candidateId)
                    .containsExactly(f.target, f.control);
        }
    }

    private static NexoraPrincipal principal(UUID user) {
        return new NexoraPrincipal(user, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID(), other = UUID.randomUUID();
        final UUID target = UUID.randomUUID(), control = UUID.randomUUID();
        final NexoraPrincipal actor = principal(owner), otherActor = principal(other);
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final RecommendationService service;
        final CandidateRepository candidates;
        final ImpressionRepository impressions;
        final PostCandidateGenerator postGenerator = mock(PostCandidateGenerator.class);
        final FeedNegativeSignals feedSignals = mock(FeedNegativeSignals.class);
        final InterestProfile interests = mock(InterestProfile.class);

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class)
                    .addAnnotatedClass(CandidateEntity.class).addAnnotatedClass(ImpressionEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var users = factory.getRepository(UserRepository.class);
            var accounts = mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(call ->
                    users.lockStateForSecurityChange(call.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            candidates = factory.getRepository(CandidateRepository.class);
            impressions = factory.getRepository(ImpressionRepository.class);
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.canViewProfileBatch(any(), anyCollection())).thenAnswer(call ->
                    call.<Collection<UUID>>getArgument(1).stream()
                            .collect(Collectors.toMap(id -> id, id -> PrivacyDecision.allow())));
            var socialGraph = mock(SocialGraph.class);
            when(socialGraph.relationships(any(), anyCollection())).thenReturn(Map.of());
            var limits = mock(ReachLimits.class);
            when(limits.limitedAmong(any(), anyCollection())).thenReturn(Set.of());
            service = new RecommendationService(accounts, candidates, impressions,
                    mock(PeopleCandidateGenerator.class), mock(CommunityCandidateGenerator.class),
                    mock(ShortVideoAccess.class), privacy, socialGraph, Clock.fixed(NOW, ZoneOffset.UTC),
                    limits, interests, mock(HashtagFollows.class), postGenerator, feedSignals);
            for (UUID id : List.of(owner, other)) {
                String handle = "recommend" + id.toString().replace("-", "").substring(0, 14);
                jdbc.update("""
                        INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                        VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                        """, id, handle, handle, "Fixture");
            }
        }

        void shown(UUID user, RecommendationDomain domain, UUID candidate) {
            tx.executeWithoutResult(s -> impressions.save(ImpressionEntity.of(UUID.randomUUID(), user,
                    domain, candidate, 1, ImpressionEntity.Outcome.SHOWN, NOW)));
        }

        void cache(UUID user, RecommendationDomain domain, UUID candidate) {
            tx.executeWithoutResult(s -> candidates.save(CandidateEntity.of(UUID.randomUUID(), user, domain,
                    CandidateEntity.CandidateType.USER, candidate, 1, RecommendationView.FALLBACK_POPULAR, NOW)));
        }

        void accept(NexoraPrincipal p, RecommendationDomain domain, UUID id) {
            tx.executeWithoutResult(s -> service.accept(p, domain, id));
        }

        void dismiss(NexoraPrincipal p, RecommendationDomain domain, UUID id) {
            tx.executeWithoutResult(s -> service.dismiss(p, domain, id));
        }

        List<RecommendationView> page(NexoraPrincipal p, RecommendationDomain domain) {
            return tx.execute(s -> service.forDomain(p, domain, 20));
        }

        List<String> outcomes(UUID user, RecommendationDomain domain, UUID candidate) {
            return jdbc.queryForList("""
                    SELECT outcome FROM recommendations_impression
                     WHERE user_id=? AND domain=? AND candidate_id=?
                    """, String.class, user, domain.name(), candidate);
        }

        int cached(UUID user, UUID candidate) {
            return jdbc.queryForObject("""
                    SELECT count(*) FROM recommendations_candidate WHERE user_id=? AND candidate_id=?
                    """, Integer.class, user, candidate);
        }

        void together(ExecutorService pool, Runnable a, Runnable b) throws Exception {
            var wrote = new CountDownLatch(1);
            var started = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> tx.executeWithoutResult(s -> {
                a.run(); wrote.countDown(); await(release);
            }));
            try {
                assertThat(wrote.await(20, TimeUnit.SECONDS)).isTrue();
                var second = pool.submit(() -> {
                    started.countDown(); tx.executeWithoutResult(s -> b.run());
                });
                assertThat(started.await(20, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> second.get(300, TimeUnit.MILLISECONDS))
                        .isInstanceOf(TimeoutException.class);
                release.countDown();
                first.get(30, TimeUnit.SECONDS);
                second.get(30, TimeUnit.SECONDS);
            } finally {
                release.countDown();
            }
        }

        @Override public void close() {
            for (UUID id : List.of(owner, other)) {
                jdbc.update("DELETE FROM recommendations_impression WHERE user_id=?", id);
                jdbc.update("DELETE FROM recommendations_candidate WHERE user_id=?", id);
                jdbc.update("DELETE FROM identity_user WHERE id=?", id);
            }
            emf.close();
        }
    }
}
