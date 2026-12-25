package com.nexora.reactions.domain;

import com.nexora.comments.domain.CommentEntity;
import com.nexora.comments.domain.CommentReactableTarget;
import com.nexora.comments.domain.CommentReaderGate;
import com.nexora.comments.domain.CommentSafety;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.ContentLabel;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.infrastructure.ReactionCounterStore;
import com.nexora.reactions.infrastructure.ReactionRepository;
import com.nexora.reactions.infrastructure.ReactionTypeRepository;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Real migrated disposable PostgreSQL/JPA queries; policy ports use synthetic decisions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommentReactionVisibilityDbTest {

    private static final Instant NOW = Instant.parse("2026-12-25T10:00:00Z");
    private static EntityManagerFactory emf;
    private static EntityManager em;
    private static TransactionTemplate tx;
    private static CommentRepository comments;
    private static ReactionRepository reactions;

    @BeforeAll
    static void repositories() {
        var dataSource = ThrowawayPostgres.dataSource();
        var config = new Configuration().addAnnotatedClass(CommentEntity.class)
                .addAnnotatedClass(ReactionEntity.class);
        config.getProperties().put("hibernate.connection.datasource", dataSource);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");
        emf = config.buildSessionFactory();
        var manager = new JpaTransactionManager(emf);
        manager.setJpaDialect(new HibernateJpaDialect());
        manager.setDataSource(dataSource);
        manager.afterPropertiesSet();
        tx = new TransactionTemplate(manager);
        em = SharedEntityManagerCreator.createSharedEntityManager(emf);
        var factory = new JpaRepositoryFactory(em);
        comments = factory.getRepository(CommentRepository.class);
        reactions = factory.getRepository(ReactionRepository.class);
    }

    @AfterAll
    static void close() {
        if (emf != null) {
            emf.close();
        }
    }

    @Test
    void storedBlockedOrWithheldAncestorRemovesItsReplyFromOrdinaryAccessAndReactions() {
        tx.executeWithoutResult(status -> {
            UUID postId = UUID.randomUUID();
            UUID owner = UUID.randomUUID();
            UUID other = UUID.randomUUID();
            NexoraPrincipal viewer = principal(UUID.randomUUID());
            CommentEntity root = CommentEntity.topLevel(UUID.randomUUID(), postId, owner, "root",
                    CommentEntity.State.PUBLISHED, NOW);
            CommentEntity middle = CommentEntity.reply(UUID.randomUUID(), root, other, "middle",
                    CommentEntity.State.PUBLISHED, NOW.plusSeconds(1));
            CommentEntity leaf = CommentEntity.reply(UUID.randomUUID(), middle, viewer.userId(), "leaf",
                    CommentEntity.State.PUBLISHED, NOW.plusSeconds(2));
            em.persist(root);
            em.persist(middle);
            em.persist(leaf);
            em.flush();
            em.clear();

            PostAccess posts = mock(PostAccess.class);
            when(posts.resolveForActor(viewer, postId)).thenReturn(Optional.of(
                    new PostAccess.PostFacts(postId, owner, PostEntity.ReplySettings.EVERYONE)));
            SocialGraph graph = mock(SocialGraph.class);
            when(graph.blockedAmong(eq(viewer.userId()), any())).thenReturn(Set.of(other));
            CommentSafety safety = mock(CommentSafety.class);
            when(safety.labelsFor(any(), eq("IN"))).thenReturn(Map.of());
            CommentReaderGate gate = new CommentReaderGate(comments, posts, safety, graph);
            var reactable = new CommentReactableTarget(comments, gate);

            List<CommentEntity> rows = new java.util.ArrayList<>(comments.findTopLevel(postId, null, Limit.of(10)));
            rows.addAll(comments.findRepliesForRoots(Set.of(root.getId())));
            assertThat(rows).hasSize(3);
            assertThat(gate.visibleAmong(viewer, postId, rows)).containsExactly(root.getId());
            assertThat(gate.resolve(viewer, leaf.getId())).isEmpty();
            assertThat(reactable.resolveForActor(viewer, leaf.getId())).isEmpty();

            when(graph.blockedAmong(eq(viewer.userId()), any())).thenReturn(Set.of());
            assertThat(gate.resolve(viewer, leaf.getId())).isPresent();
            assertThat(reactable.resolveForActor(viewer, leaf.getId())).isPresent();
            when(safety.labelsFor(any(), eq("IN"))).thenReturn(Map.of(middle.getId(),
                    new ContentLabel(true, false, false)));
            assertThat(gate.visibleAmong(viewer, postId, rows)).containsExactly(root.getId());
            assertThat(reactable.resolveForActor(viewer, leaf.getId())).isEmpty();
            status.setRollbackOnly();
        });
    }

    @Test
    void actualKeysetScansPastDeniedRowsWithoutPuttingTheirIdsOrTimesInCursor() {
        tx.executeWithoutResult(status -> {
            UUID target = UUID.randomUUID();
            UUID a = UUID.fromString("33333333-3333-4333-8333-333333333333");
            UUID b = UUID.fromString("22222222-2222-4222-8222-222222222222");
            UUID c = UUID.fromString("11111111-1111-4111-8111-111111111111");
            Instant at = NOW.minusSeconds(100).plusNanos(123_456_000L);
            for (int i = 0; i < 55; i++) {
                em.persist(new ReactionEntity(UUID.randomUUID(), ReactionTarget.POST, target,
                        UUID.randomUUID(), "LOVE", NOW.minusSeconds(i)));
            }
            for (UUID actor : List.of(a, b, c)) {
                em.persist(new ReactionEntity(UUID.randomUUID(), ReactionTarget.POST, target, actor, "LIKE", at));
            }
            em.flush();
            em.clear();

            NexoraPrincipal viewer = principal(UUID.randomUUID());
            PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
            when(privacy.canViewProfileBatch(eq(viewer), any())).thenAnswer(invocation -> {
                Collection<UUID> candidates = invocation.getArgument(1);
                Map<UUID, PrivacyDecision> decisions = new HashMap<>();
                for (UUID actor : candidates) {
                    decisions.put(actor, Set.of(a, b, c).contains(actor) ? PrivacyDecision.allow()
                            : PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                                    PrivacyDecision.Rule.BLOCK, "blocked"));
                }
                return decisions;
            });
            ReactableTarget post = mock(ReactableTarget.class);
            when(post.targetType()).thenReturn(ReactionTarget.POST);
            when(post.resolveForActor(viewer, target)).thenReturn(Optional.of(new ReactableTarget.Resolved(target, a)));
            Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
            ReactionService service = new ReactionService(reactions, mock(ReactionCounterStore.class),
                    mock(ReactionTypeRepository.class), mock(RateLimiter.class), mock(DomainEventPublisher.class),
                    clock, List.of(post), new SignedCursor(PropertiesFixture.defaults(), clock),
                    PropertiesFixture.defaults(), privacy);

            assertThat(service.actors(viewer, ReactionTarget.POST, target, null)).containsExactly(a, b, c);
            Page<ReactionService.ReactionActor> first = service.actorsPage(viewer, ReactionTarget.POST,
                    target, null, null, 2);
            assertThat(first.items()).extracting(ReactionService.ReactionActor::userId).containsExactly(a, b);
            assertThat(first.items()).extracting(ReactionService.ReactionActor::reactionType).containsOnly("LIKE");
            assertThat(first.items()).extracting(ReactionService.ReactionActor::reactedAt).containsOnly(at);
            assertThat(first.totalCount()).isNull();
            assertThat(first.nextCursor()).isNotBlank();
            Page<ReactionService.ReactionActor> second = service.actorsPage(viewer, ReactionTarget.POST, target,
                    null, first.nextCursor(), 2);
            assertThat(second.items()).extracting(ReactionService.ReactionActor::userId).containsExactly(c);
            assertThat(second.nextCursor()).isNull();
            assertThat(second.totalCount()).isNull();
            assertThat(service.actors(viewer, ReactionTarget.POST, target, "LOVE")).isEmpty();
            status.setRollbackOnly();
        });
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
