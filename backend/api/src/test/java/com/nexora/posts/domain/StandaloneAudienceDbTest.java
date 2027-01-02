package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.api.PostView;
import com.nexora.posts.web.PostController;
import com.nexora.posts.web.PostController.StandaloneAudience;
import com.nexora.posts.web.PostController.StandaloneAudienceRequest;
import com.nexora.posts.infrastructure.*;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Ordinary own standalone post audience receipts and conditional edits on PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class StandaloneAudienceDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00.123456789Z");

    @Test void fiveOrdinaryChoicesPreserveExactOwnPostAndEvents() {
        try (var f = new Fixture()) {
            UUID id = f.post();
            var before = f.read(id);
            assertThat(before.viewerCanChangeStandaloneAudience()).isTrue();
            Audience expected = Audience.PUBLIC;
            for (Audience desired : List.of(Audience.FOLLOWERS, Audience.FRIENDS, Audience.CLOSE_FRIENDS,
                    Audience.PRIVATE, Audience.PUBLIC)) {
                var receipt = f.patch(id, expected, desired);
                assertThat(receipt.audience()).isEqualTo(desired.name());
                assertThat(receipt.viewerCanChangeStandaloneAudience()).isTrue();
                assertUnchanged(before, receipt);
                assertThat(f.read(id).audience()).isEqualTo(desired.name());
                assertThat(f.live(id).getAudience()).isEqualTo(desired);
                expected = desired;
            }
            var events = org.mockito.ArgumentCaptor.forClass(PostEvents.PostAudienceChanged.class);
            verify(f.events, times(5)).publish(events.capture());
            assertThat(events.getAllValues()).extracting(PostEvents.PostAudienceChanged::newAudience)
                    .containsExactly(Audience.FOLLOWERS, Audience.FRIENDS, Audience.CLOSE_FRIENDS,
                            Audience.PRIVATE, Audience.PUBLIC);
            assertThat(events.getAllValues()).allSatisfy(e -> {
                assertThat(e.postId()).isEqualTo(id);
                assertThat(e.authorId()).isEqualTo(f.owner);
            });
        }
    }

    @Test void effectiveCeilingAndNoOpKeepExistingSemantics() {
        try (var f = new Fixture()) {
            UUID id = f.post();
            f.ceiling(PrivacyLevel.FRIENDS);
            var receipt = f.patch(id, Audience.PUBLIC, Audience.PUBLIC);
            assertThat(receipt.audience()).isEqualTo("FRIENDS");
            assertThat(f.live(id).getAudience()).isEqualTo(Audience.FRIENDS);
            var same = f.patch(id, Audience.FRIENDS, Audience.PUBLIC);
            assertThat(same.audience()).isEqualTo("FRIENDS");
            verify(f.events, times(1)).publish(any(PostEvents.PostAudienceChanged.class));
        }
    }

    @Test void staleExpectedAudienceNeverOverwritesOrdinaryOwnChange() {
        try (var f = new Fixture()) {
            UUID id = f.post();
            f.patch(id, Audience.PUBLIC, Audience.FRIENDS);
            assertThatThrownBy(() -> f.patch(id, Audience.PUBLIC, Audience.PRIVATE))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
            assertThat(f.read(id).audience()).isEqualTo("FRIENDS");
            verify(f.events, times(1)).publish(any(PostEvents.PostAudienceChanged.class));
        }
    }

    @Test void concurrentOwnEditsCompareAfterExistingOwnedRowLock() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID id = f.post();
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> f.tx.execute(s -> {
                var receipt = f.patchCurrent(id, Audience.PUBLIC, Audience.FRIENDS);
                held.countDown();
                await(release);
                return receipt;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var second = pool.submit(() -> f.patch(id, Audience.PUBLIC, Audience.PRIVATE));
                assertThatThrownBy(() -> second.get(500, TimeUnit.MILLISECONDS))
                        .isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(first.get(30, TimeUnit.SECONDS).audience()).isEqualTo("FRIENDS");
                assertThatThrownBy(() -> second.get(30, TimeUnit.SECONDS))
                        .isInstanceOfSatisfying(ExecutionException.class,
                                e -> assertThat(e.getCause()).isInstanceOfSatisfying(NexoraException.class,
                                        n -> assertThat(n.code()).isEqualTo(ErrorCode.CONFLICT)));
                assertThat(f.read(id).audience()).isEqualTo("FRIENDS");
                verify(f.events, times(1)).publish(any(PostEvents.PostAudienceChanged.class));
            } finally {
                release.countDown();
            }
        }
    }

    @Test void ordinaryImageMetadataAndExistingAttachmentOrderAreUnchanged() {
        try (var f = new Fixture()) {
            UUID id = f.post(), asset = UUID.randomUUID();
            f.jdbc.update("UPDATE posts_post SET kind='IMAGE' WHERE id=?", id);
            f.jdbc.update("INSERT INTO posts_media(post_id,media_asset_id,sort_order) VALUES (?,?,0)", id, asset);
            var mediaView = new MediaView(asset, "IMAGE", "READY", "image/jpeg", 640, 480, null,
                    "Synthetic description", null, List.of(), null);
            when(f.media.renderAll(anyCollection())).thenReturn(Map.of(asset, mediaView));
            var before = f.read(id);
            assertThat(before.media()).containsExactly(mediaView);
            assertThat(before.viewerCanChangeStandaloneAudience()).isTrue();
            var receipt = f.patch(id, Audience.PUBLIC, Audience.PRIVATE);
            assertUnchanged(before, receipt);
            assertThat(receipt.media()).containsExactly(mediaView);
            assertThat(f.read(id).media()).containsExactly(mediaView);
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM posts_media WHERE post_id=?",
                    Integer.class, id)).isOne();
        }
    }

    @Test void ownOtherPostKindsHaveNoStandaloneAffordanceOrMutation() throws Exception {
        try (var f = new Fixture()) {
            UUID event = f.post(), community = f.post(), page = f.post(), root = f.post(),
                    quote = f.post(), reel = f.post(), custom = f.post(), archived = f.post();
            f.jdbc.update("UPDATE posts_post SET event_id=? WHERE id=?", UUID.randomUUID(), event);
            f.jdbc.update("UPDATE posts_post SET community_id=? WHERE id=?", UUID.randomUUID(), community);
            f.jdbc.update("UPDATE posts_post SET author_page_id=? WHERE id=?", UUID.randomUUID(), page);
            f.jdbc.update("UPDATE posts_post SET kind='QUOTE',original_post_id=? WHERE id=?", root, quote);
            f.jdbc.update("UPDATE posts_post SET kind='SHORT_VIDEO' WHERE id=?", reel);
            f.jdbc.update("UPDATE posts_post SET audience='CUSTOM' WHERE id=?", custom);
            f.jdbc.update("UPDATE posts_post SET archived_at=? WHERE id=?", java.sql.Timestamp.from(NOW), archived);
            for (UUID id : List.of(event, community, page, quote, reel, archived)) {
                assertThat(f.read(id).viewerCanChangeStandaloneAudience()).isFalse();
                assertThatThrownBy(() -> f.patch(id, Audience.PUBLIC, Audience.PRIVATE))
                        .isInstanceOfSatisfying(NexoraException.class,
                                e -> assertThat(e.code()).isEqualTo(ErrorCode.UNPROCESSABLE));
                assertThat(f.live(id).getAudience()).isEqualTo(Audience.PUBLIC);
            }
            assertThat(f.read(custom).viewerCanChangeStandaloneAudience()).isFalse();
            assertThat(f.live(custom).getAudience()).isEqualTo(Audience.CUSTOM);
            assertThat(new com.nexora.platform.PlatformConfiguration().nexoraObjectMapper()
                    .writeValueAsString(f.read(event))).doesNotContain("eventId");
            verifyNoInteractions(f.events);
        }
    }

    @Test void legacyOrdinaryOwnAudienceRouteStillUsesExistingReceipt() {
        try (var f = new Fixture()) {
            UUID id = f.post();
            var before = f.read(id);
            var receipt = f.tx.execute(s -> f.service.changeAudience(f.actor, id, Audience.FRIENDS, List.of()));
            assertThat(receipt.audience()).isEqualTo("FRIENDS");
            assertThat(f.read(id).audience()).isEqualTo("FRIENDS");
            assertUnchanged(before, receipt);
            verify(f.events, times(1)).publish(any(PostEvents.PostAudienceChanged.class));
        }
    }

    private static void assertUnchanged(PostView before, PostView after) {
        assertThat(after.id()).isEqualTo(before.id());
        assertThat(after.authorId()).isEqualTo(before.authorId());
        assertThat(after.isOwn()).isTrue();
        assertThat(after.state()).isEqualTo(before.state());
        assertThat(after.kind()).isEqualTo(before.kind());
        assertThat(after.body()).isEqualTo(before.body());
        assertThat(after.media()).isEqualTo(before.media());
        assertThat(after.createdAt()).isEqualTo(before.createdAt());
        assertThat(after.editedAt()).isEqualTo(before.editedAt());
        assertThat(after.reactionCount()).isEqualTo(before.reactionCount());
        assertThat(after.commentCount()).isEqualTo(before.commentCount());
        assertThat(after.shareCount()).isEqualTo(before.shareCount());
    }

    private static void await(CountDownLatch latch) {
        try { if (!latch.await(25,TimeUnit.SECONDS)) throw new AssertionError("fixture timeout"); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
    }

    private static NexoraPrincipal principal(UUID owner) {
        return new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(Permission.POSTS_POST_AUDIENCE_WRITE_OWN),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final NexoraPrincipal actor = principal(owner);
        final DomainEventPublisher events = mock(DomainEventPublisher.class);
        final MediaAccess media = mock(MediaAccess.class);
        final PostVisibility visibility = mock(PostVisibility.class);
        final List<UUID> ids = new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostRepository posts;
        final PostService service;
        final PostController controller;
        final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);

        Fixture() {
            this(NOW);
        }

        @SuppressWarnings("unchecked")
        Fixture(Instant clockTime) {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class)
                    .addAnnotatedClass(PostMediaEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            posts = factory.getRepository(PostRepository.class);
            var entities = factory.getRepository(PostEntityRefRepository.class);
            var props = PropertiesFixture.defaults();
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var accounts = mock(AccountDirectory.class);
            when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,
                    "fixture","Fixture", NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "en","UTC","ROW",null,false,false)));
            var extractor = mock(PostEntityExtractor.class);
            when(extractor.extract(any(),any(),any())).thenReturn(
                    new PostEntityExtractor.Extraction(List.of(),List.of()));
            var linkGuard = mock(LinkGuard.class);
            when(linkGuard.check(any(),any(),any())).thenReturn(new LinkGuard.Result(false,List.of()));
            var clock = Clock.fixed(clockTime, ZoneOffset.UTC);
            when(privacy.settingsOf(owner)).thenReturn(com.nexora.privacy.api.PrivacySettings.defaults(owner,false));
            when(visibility.decide(eq(actor),any())).thenReturn(com.nexora.privacy.api.PrivacyDecision.allow());
            service = new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),factory.getRepository(PostMediaRepository.class),
                    extractor,privacy,new VisibilityEvaluator(),visibility,
                    accounts,mock(ViewerReactions.class),media,mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),mock(PollService.class),mock(RateLimiter.class),events,
                    mock(CommunityAccess.class),mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),
                    mock(SocialGraph.class),new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    linkGuard,mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
            controller = new PostController(service, mock(PostInsightsService.class));
        }

        void ceiling(PrivacyLevel level) {
            var values = new EnumMap<PrivacySetting, Object>(PrivacySettings.defaults(owner, false).values());
            values.put(PrivacySetting.POST_VISIBILITY_CEILING, level);
            when(privacy.settingsOf(owner)).thenReturn(new PrivacySettings(owner, values,
                    Set.of(PrivacySetting.POST_VISIBILITY_CEILING.key()), false));
        }

        PostView read(UUID id) {
            return tx.execute(s -> service.read(actor, id));
        }

        PostView patch(UUID id, Audience expected, Audience desired) {
            return tx.execute(s -> patchCurrent(id, expected, desired));
        }

        PostView patchCurrent(UUID id, Audience expected, Audience desired) {
            CurrentPrincipal.set(actor);
            try {
                return controller.changeStandaloneAudience(id, new StandaloneAudienceRequest(
                        StandaloneAudience.valueOf(expected.name()), StandaloneAudience.valueOf(desired.name())));
            } finally {
                CurrentPrincipal.clear();
            }
        }

        UUID post() {
            UUID id = UUID.randomUUID();
            ids.add(id);
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,kind,body,audience,state,created_at,updated_at)
                    VALUES (?,?,'TEXT','Origin fixture','PUBLIC','PUBLISHED',?,?)
                    """, id, owner, java.sql.Timestamp.from(NOW.minusSeconds(60)),
                    java.sql.Timestamp.from(NOW.minusSeconds(60)));
            return id;
        }

        PostEntity live(UUID id) {
            return tx.execute(s -> posts.findLive(id).orElseThrow());
        }

        @Override public void close() {
            ids.reversed().forEach(id -> jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",id,owner));
            emf.close();
        }
    }
}
