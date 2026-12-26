package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.domain.*;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.*;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Real synthetic post/community rows and outbox using actual cross-module growth lock. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityPostQuarantineDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test void quarantineBlocksNewOrdinaryAndHeldPostAndApprovalWithoutLosingExistingPending() {
        try (var f = new Fixture()) {
            UUID open = f.community(false), review = f.community(true);
            UUID held = f.held(review);
            f.quarantine(open);
            f.quarantine(review);
            code(ErrorCode.FORBIDDEN, () -> f.create(open));
            code(ErrorCode.FORBIDDEN, () -> f.create(review));
            code(ErrorCode.FORBIDDEN, () -> f.approve(review, held));
            assertThat(f.rows(open)).isZero();
            assertThat(f.rows(review)).isOne();
            assertThat(f.state(held)).isEqualTo("PENDING_APPROVAL");
            assertThat(f.count(open)).isZero();
            assertThat(f.count(review)).isZero();
            assertThat(f.events(open)).isZero();
            assertThat(f.events(review)).isZero();

            // Exact expiry while the quarantine row marker still exists.
            f.clock.now = NOW.plus(Duration.ofHours(24));
            var published = f.create(open);
            assertThat(published.communityId()).isEqualTo(open);
            assertThat(published.state()).isEqualTo("PUBLISHED");
            f.approve(review, held);
            assertThat(f.state(held)).isEqualTo("PUBLISHED");
            assertThat(f.count(open)).isOne();
            assertThat(f.count(review)).isOne();
            assertThat(f.events(open)).isOne();
            assertThat(f.events(review)).isOne();
        }
    }

    @Test void currentQuarantineWinningAfterHeldSubmissionFlushRollsBackPostAndReceipt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID review = f.community(true);
            var reached = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            doAnswer(call -> {
                reached.countDown(); await(release); return call.callRealMethod();
            }).when(f.access).requireGrowthOpenForUpdate(review);
            var waiting = pool.submit(() -> f.create(review));
            try {
                assertThat(reached.await(20, TimeUnit.SECONDS)).isTrue();
                pool.submit(() -> f.quarantine(review)).get(30, TimeUnit.SECONDS);
                release.countDown();
                assertThatThrownBy(() -> waiting.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class, failure -> assertThat(failure.code()).isEqualTo(ErrorCode.FORBIDDEN)));
                assertThat(f.rows(review)).isZero();
                assertThat(f.count(review)).isZero();
                assertThat(f.events(review)).isZero();
            } finally {
                release.countDown();
            }
            f.clock.now = NOW.plus(Duration.ofHours(24));
            var held = f.create(review);
            assertThat(held.state()).isEqualTo("PENDING_APPROVAL");
            assertThat(f.rows(review)).isOne();
            assertThat(f.count(review)).isZero();
            assertThat(f.events(review)).isZero();
        }
    }

    private static void code(ErrorCode expected, Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(expected));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class AdjustableClock extends Clock {
        volatile Instant now = NOW;
        @Override public Instant instant() { return now; }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return Clock.fixed(now, zone); }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID(), author = UUID.randomUUID();
        final NexoraPrincipal ownerActor = principal(owner), authorActor = principal(author);
        final List<UUID> ids = new ArrayList<>();
        final AdjustableClock clock = new AdjustableClock();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final PostRepository posts;
        final CommunityAccessImpl access;
        final CommunityQuarantineStore store;
        final PostService postService;

        @SuppressWarnings("unchecked")
        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class)
                    .addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            communities = factory.getRepository(CommunityRepository.class);
            memberships = factory.getRepository(MembershipRepository.class);
            posts = factory.getRepository(PostRepository.class);
            var entities = factory.getRepository(PostEntityRefRepository.class);
            access = spy(new CommunityAccessImpl(communities, memberships, factory.getRepository(BanRepository.class), clock));
            store = new CommunityQuarantineStore(jdbc);
            var events = new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(), clock);
            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(any(UUID.class))).thenAnswer(call -> Optional.of(new AccountDirectory.Account(
                    call.getArgument(0), "fixture", "Fixture", NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW", null, false, false)));
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(any(UUID.class))).thenAnswer(call -> PrivacySettings.defaults(call.getArgument(0), false));
            when(privacy.canCompleteMutualAction(any(), any())).thenReturn(PrivacyDecision.allow());
            var visibility = mock(PostVisibility.class);
            when(visibility.decide(any(), any())).thenReturn(PrivacyDecision.allow());
            var extractor = mock(PostEntityExtractor.class);
            when(extractor.extract(any(), any(), any())).thenReturn(new PostEntityExtractor.Extraction(List.of(), List.of()));
            var linkGuard = mock(LinkGuard.class);
            when(linkGuard.check(any(), any(), any())).thenReturn(new LinkGuard.Result(false, List.of()));
            var props = PropertiesFixture.defaults();
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            postService = new PostService(posts, entities, mock(CustomAudienceMemberRepository.class),
                    mock(PostMediaRepository.class), extractor, privacy, new VisibilityEvaluator(), visibility,
                    accounts, mock(ViewerReactions.class), mock(MediaAccess.class), mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class), mock(PollService.class), mock(RateLimiter.class), events,
                    access, mock(PageAccess.class), clock, props, limits, mock(HashtagStore.class),
                    mock(SocialGraph.class), new SignedCursor(props, clock),
                    new PostSchedulingProperties(true, null, null, 0, 0, null), linkGuard,
                    mock(ObjectProvider.class), mock(LinkPreviewStore.class), mock(LinkPreviewEnqueuer.class));
        }

        UUID community(boolean approval) {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                communities.saveAndFlush(CommunityEntity.create(id, "fixture-" + id, "Fixture", null,
                        CommunityVisibility.PUBLIC, null, owner, false, approval, true, NOW));
                memberships.save(MembershipEntity.owner(id, owner, NOW));
                memberships.save(MembershipEntity.member(id, author, NOW));
            });
            return id;
        }

        UUID held(UUID c) {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(s -> posts.save(PostEntity.publishToCommunity(id, author,
                    PostEntity.Kind.TEXT, "Synthetic held fixture", Audience.PUBLIC,
                    PostEntity.ReplySettings.EVERYONE, true, "en", null, c, true, NOW)));
            return id;
        }

        void quarantine(UUID c) {
            tx.executeWithoutResult(s -> store.apply(c, owner, UUID.randomUUID(), UUID.randomUUID(),
                    clock.instant(), clock.instant().plus(Duration.ofHours(24)), com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.SPAM));
        }

        PostView create(UUID c) {
            return tx.execute(s -> postService.create(authorActor, new PostService.CreatePostCommand(
                    "Synthetic post fixture", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE,
                    true, "en", List.of(), List.of(), null, c, null, null)));
        }

        void approve(UUID c, UUID id) {
            tx.executeWithoutResult(s -> postService.approveCommunityPost(ownerActor, c, id));
        }

        int rows(UUID c) {
            return jdbc.queryForObject("SELECT count(*) FROM posts_post WHERE community_id=?",
                    Integer.class, c);
        }

        int count(UUID c) {
            return jdbc.queryForObject("SELECT post_count FROM communities_community WHERE id=?",
                    Integer.class, c);
        }

        String state(UUID id) {
            return jdbc.queryForObject("SELECT state FROM posts_post WHERE id=?", String.class, id);
        }

        int events(UUID c) {
            return jdbc.queryForObject("""
                    SELECT count(*) FROM platform_outbox_event WHERE event_type='posts.PostCreated'
                      AND payload->>'communityId'=?
                    """, Integer.class, c.toString());
        }

        @Override public void close() {
            for (UUID id : ids) {
                jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'communityId'=?", id.toString());
                jdbc.update("DELETE FROM posts_post WHERE community_id=?", id);
                jdbc.update("DELETE FROM communities_community WHERE id=? AND owner_id=?", id, owner);
            }
            emf.close();
        }
    }
}
