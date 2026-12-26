package com.nexora.recommendations.domain;

import com.nexora.feed.api.FeedNegativeSignals;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ReachLimits;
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
import com.nexora.socialgraph.domain.BlockEntity;
import com.nexora.socialgraph.domain.FollowEntity;
import com.nexora.socialgraph.domain.SocialGraphService;
import com.nexora.socialgraph.infrastructure.*;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.*;
import java.util.*;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

/** Synthetic candidate and follow fixtures; no real accounts or actions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class RecommendationPendingFollowDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void currentOwnPendingNotRecommendedOrImpressedUntilCanceledAndApprovedStillExcluded() {
        try (var f = new Fixture()) {
            UUID outgoing = f.follow(f.owner, f.target);
            f.follow(f.other, f.owner);
            for (var domain : List.of(RecommendationDomain.PEOPLE, RecommendationDomain.CREATORS)) {
                f.cache(f.owner, domain, f.target);
                f.cache(f.owner, domain, f.other);
            }
            assertThat(f.pending(f.owner)).containsExactly(f.target);
            assertThat(f.pending(f.target)).isEmpty();
            assertThat(f.pending(f.other)).containsExactly(f.owner);
            assertThat(f.tx.execute(s -> f.graph.relationship(f.owner, f.target)).viewerFollowsTarget()).isFalse();
            assertThat(f.tx.execute(s -> f.graph.relationship(f.owner, f.other)).targetFollowsViewer()).isFalse();

            for (var domain : List.of(RecommendationDomain.PEOPLE, RecommendationDomain.CREATORS)) {
                assertThat(f.page(domain)).extracting(RecommendationView::candidateId).containsExactly(f.other);
                assertThat(f.impressions(domain, f.target)).isZero();
            }
            f.tx.executeWithoutResult(s -> f.follows.deleteById(outgoing));
            assertThat(f.pending(f.owner)).isEmpty();
            for (var domain : List.of(RecommendationDomain.PEOPLE, RecommendationDomain.CREATORS)) {
                assertThat(f.page(domain)).extracting(RecommendationView::candidateId)
                        .containsExactlyInAnyOrder(f.target, f.other);
                assertThat(f.impressions(domain, f.target)).isOne();
            }
            UUID again = f.follow(f.owner, f.target);
            f.tx.executeWithoutResult(s -> f.follows.activatePending(again, f.target));
            assertThat(f.pending(f.owner)).isEmpty();
            assertThat(f.tx.execute(s -> f.graph.relationship(f.owner, f.target)).viewerFollowsTarget()).isTrue();
            for (var domain : List.of(RecommendationDomain.PEOPLE, RecommendationDomain.CREATORS)) {
                assertThat(f.page(domain)).extracting(RecommendationView::candidateId).containsExactly(f.other);
                assertThat(f.impressions(domain, f.target)).isOne();
            }
        }
    }

    @Test void batchOnlyNamesOwnRequestedCandidateSubsetAndNeverReturnsBlockedStaleEdge() {
        try (var f = new Fixture()) {
            f.follow(f.owner, f.target);
            f.follow(f.owner, f.other);
            assertThat(f.tx.<Set<UUID>>execute(s -> f.graph.outgoingPendingFolloweeIdsAmong(f.owner, List.of(f.target))))
                    .containsExactly(f.target);
            assertThat(f.tx.<Set<UUID>>execute(s -> f.graph.outgoingPendingFolloweeIdsAmong(f.owner, List.of()))).isEmpty();
            f.tx.executeWithoutResult(s -> f.blocks.save(new BlockEntity(UUID.randomUUID(), f.target, f.owner, NOW)));
            assertThat(f.pending(f.owner)).containsExactly(f.other);
            assertThat(f.pending(f.target)).isEmpty();
            assertThat(f.tx.execute(s -> f.graph.relationship(f.owner, f.target)).blocked()).isTrue();
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID(), target = UUID.randomUUID(), other = UUID.randomUUID();
        final NexoraPrincipal viewer = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final FollowRepository follows;
        final BlockRepository blocks;
        final SocialGraphService graph;
        final CandidateRepository candidates;
        final RecommendationService recommendations;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            var cfg = new Configuration().addAnnotatedClass(FollowEntity.class).addAnnotatedClass(BlockEntity.class)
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
            follows = factory.getRepository(FollowRepository.class);
            blocks = factory.getRepository(BlockRepository.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            graph = new SocialGraphService(blocks, follows, mock(FriendshipRepository.class),
                    mock(CloseFriendRepository.class), mock(RestrictRepository.class), mock(MuteRepository.class),
                    mock(FriendRequestRepository.class), clock, mock(GraphCounterStore.class));
            candidates = factory.getRepository(CandidateRepository.class);
            var impressions = factory.getRepository(ImpressionRepository.class);
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.canViewProfileBatch(any(), anyCollection())).thenAnswer(call ->
                    call.<Collection<UUID>>getArgument(1).stream()
                            .collect(Collectors.toMap(id -> id, id -> PrivacyDecision.allow())));
            var reach = mock(ReachLimits.class);
            when(reach.limitedAmong(any(), anyCollection())).thenReturn(Set.of());
            recommendations = new RecommendationService(mock(AccountDirectory.class), candidates, impressions,
                    mock(PeopleCandidateGenerator.class), mock(CommunityCandidateGenerator.class),
                    mock(ShortVideoAccess.class), privacy, graph, clock, reach, mock(InterestProfile.class),
                    mock(HashtagFollows.class), mock(PostCandidateGenerator.class), mock(FeedNegativeSignals.class));
        }

        UUID follow(UUID from, UUID to) {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(s -> follows.save(new FollowEntity(id, from, to, FollowEntity.State.PENDING, NOW)));
            return id;
        }

        Set<UUID> pending(UUID user) {
            return tx.execute(s -> graph.outgoingPendingFolloweeIdsAmong(user, List.of(owner, target, other)));
        }

        void cache(UUID user, RecommendationDomain domain, UUID candidate) {
            tx.executeWithoutResult(s -> candidates.save(CandidateEntity.of(UUID.randomUUID(), user, domain,
                    CandidateEntity.CandidateType.USER, candidate, 1, RecommendationView.FALLBACK_POPULAR, NOW)));
        }

        List<RecommendationView> page(RecommendationDomain domain) {
            return tx.execute(s -> recommendations.forDomain(viewer, domain, 20));
        }

        int impressions(RecommendationDomain domain, UUID candidate) {
            return ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM recommendations_impression WHERE user_id=? AND domain=? AND candidate_id=?
                    """, Integer.class, owner, domain.name(), candidate);
        }

        @Override public void close() {
            var jdbc = ThrowawayPostgres.jdbc();
            jdbc.update("DELETE FROM recommendations_impression WHERE user_id=?", owner);
            jdbc.update("DELETE FROM recommendations_candidate WHERE user_id=?", owner);
            jdbc.update("DELETE FROM socialgraph_follow WHERE follower_id=? OR followee_id=?", owner, owner);
            jdbc.update("DELETE FROM socialgraph_block WHERE blocker_id=? AND blocked_id=?", target, owner);
            emf.close();
        }
    }
}
