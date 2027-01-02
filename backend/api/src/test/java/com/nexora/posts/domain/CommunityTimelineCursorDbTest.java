package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.ContentSafety;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.*;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.Relationship;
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

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual community timeline with ordinary synthetic public posts. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityTimelineCursorDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void signedTiedTimesContinueAllPublicPostsWithoutChangingLegacy() {
        try (var f = new Fixture()) {
            UUID community = f.community();
            long prefix = UUID.randomUUID().getMostSignificantBits();
            UUID first = new UUID(prefix, 300), second = new UUID(prefix, 200), third = new UUID(prefix, 100);
            f.post(community, first, NOW, false);
            f.post(community, second, NOW, false);
            f.post(community, third, NOW, false);
            var a = f.legacy(f.viewer, community, null, 2);
            assertThat(a).hasSize(2);
            var b = f.legacy(f.viewer, community, a.getLast().createdAt(), 2);
            assertThat(b).isEmpty(); // Legacy timestamp route remains unchanged.
            var firstPage = f.read(f.viewer, community, null, 2);
            assertThat(firstPage.items()).extracting(PostView::id).containsExactly(first, second);
            assertThat(firstPage.items()).allSatisfy(post -> assertThat(post.communityId()).isEqualTo(community));
            assertThat(firstPage.totalCount()).isNull();
            assertThat(firstPage.nextCursor()).isNotBlank();
            var retry = f.read(f.viewer, community, firstPage.nextCursor(), 2);
            assertThat(retry.items()).extracting(PostView::id).containsExactly(third);
            assertThat(retry.nextCursor()).isNull();
            assertThat(f.read(f.viewer, community, firstPage.nextCursor(), 2)).isEqualTo(retry);
        }
    }

    @Test void legacyDistinctTimesContinueNormally() {
        try (var f = new Fixture()) {
            UUID community = f.community();
            UUID first = UUID.randomUUID(), second = UUID.randomUUID(), third = UUID.randomUUID();
            f.post(community, first, NOW, false);
            f.post(community, second, NOW.minusNanos(1000), false);
            f.post(community, third, NOW.minusNanos(2000), false);
            var a = f.legacy(f.viewer, community, null, 2);
            assertThat(a).extracting(PostView::id).containsExactly(first, second);
            assertThat(f.legacy(f.viewer, community, a.getLast().createdAt(), 2))
                    .extracting(PostView::id).containsExactly(third);
        }
    }

    @Test void anonymousPublicMicrosecondContinuationAndSingleCommunity() {
        try (var f = new Fixture()) {
            UUID community = f.community(), other = f.community();
            UUID first = UUID.randomUUID(), second = UUID.randomUUID(), third = UUID.randomUUID();
            f.post(community, first, NOW, false);
            f.post(community, second, NOW.minusNanos(1000), false);
            f.post(community, third, NOW.minusNanos(2000), false);
            f.post(other, UUID.randomUUID(), NOW.plusSeconds(1), false);
            var a = f.read(null, community, null, 1);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first);
            var b = f.read(null, community, a.nextCursor(), 1);
            assertThat(b.items()).extracting(PostView::id).containsExactly(second);
            var c = f.read(null, community, b.nextCursor(), 1);
            assertThat(c.items()).extracting(PostView::id).containsExactly(third);
            assertThat(c.nextCursor()).isNull();
            assertThat(c.totalCount()).isNull();
        }
    }

    @Test void sparseOrdinaryProjectionContinuesPastUnresolvedAuthorRows() {
        try (var f = new Fixture()) {
            UUID community = f.community(), first = UUID.randomUUID(), second = UUID.randomUUID();
            f.post(community, first, NOW.plusSeconds(2), false);
            f.bulkUnprojected(community, 55);
            f.post(community, second, NOW.minusSeconds(2), false);
            var a = f.read(f.viewer, community, null, 1);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first);
            assertThat(a.nextCursor()).isNotBlank();
            var b = f.read(f.viewer, community, a.nextCursor(), 1);
            assertThat(b.items()).extracting(PostView::id).containsExactly(second);
            assertThat(b.nextCursor()).isNull();
        }
    }

    @Test void trueExhaustionAndBoundedUncertaintyDoNotInventCompletion() {
        try (var f = new Fixture()) {
            UUID community = f.community();
            f.bulkUnprojected(community, PostService.COMMUNITY_TIMELINE_SCAN_MAX);
            var a = f.read(f.viewer, community, null, 2);
            assertThat(a.items()).isEmpty();
            assertThat(a.nextCursor()).isNull();
            assertThat(a.totalCount()).isNull();
            f.post(community, UUID.randomUUID(), NOW.minusSeconds(1), true);
            assertThatThrownBy(() -> f.read(f.viewer, community, null, 2))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        }
    }

    @Test void shortVisiblePageRetainsContinuationAtScanBound() {
        try (var f = new Fixture()) {
            UUID community = f.community(), first = UUID.randomUUID(), second = UUID.randomUUID();
            f.post(community, first, NOW.plusSeconds(1), false);
            f.bulkUnprojected(community, PostService.COMMUNITY_TIMELINE_SCAN_MAX - 1);
            f.post(community, second, NOW.minusSeconds(1), false);
            var a = f.read(f.viewer, community, null, 2);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first);
            assertThat(a.nextCursor()).isNotBlank();
            var b = f.read(f.viewer, community, a.nextCursor(), 2);
            assertThat(b.items()).extracting(PostView::id).containsExactly(second);
            assertThat(b.nextCursor()).isNull();
        }
    }

    @Test void ordinaryArchivedPostsAbsentAndExactFullPageEnds() {
        try (var f = new Fixture()) {
            UUID community = f.community(), first = UUID.randomUUID(), second = UUID.randomUUID();
            UUID archived = UUID.randomUUID();
            f.post(community, first, NOW, false);
            f.post(community, second, NOW.minusSeconds(1), false);
            f.post(community, archived, NOW.plusSeconds(1), false);
            f.jdbc.update("UPDATE posts_post SET archived_at=? WHERE id=?", java.sql.Timestamp.from(NOW), archived);
            var a = f.read(f.viewer, community, null, 2);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first, second);
            assertThat(a.nextCursor()).isNull();
        }
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostService service;
        final SignedCursor cursor;
        final NexoraPrincipal viewer = principal();
        final UUID author = UUID.randomUUID();
        final PageAccess pages = mock(PageAccess.class);
        final UUID unprojectedAuthor = UUID.randomUUID();
        final Set<UUID> communities = new HashSet<>();

        @SuppressWarnings("unchecked")
        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var posts = factory.getRepository(PostRepository.class);
            var entities = factory.getRepository(PostEntityRefRepository.class);
            var accounts = mock(AccountDirectory.class);
            var account = new AccountDirectory.Account(author, "fixture", "Fixture", NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW", null, false, false);
            when(accounts.findAllById(anyCollection())).thenReturn(List.of(account));
            when(accounts.findById(author)).thenReturn(Optional.of(account));
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(anyCollection())).thenReturn(Map.of(author, PrivacySettings.defaults(author, false)));
            when(privacy.relationshipFor(any(), eq(author))).thenAnswer(call -> {
                NexoraPrincipal reader = call.getArgument(0);
                return Relationship.none(reader == null ? null : reader.userId(), author);
            });
            var visibility = new VisibilityEvaluator();
            var safety = mock(ContentSafety.class);
            var customAudience = mock(CustomAudienceMemberRepository.class);
            var community = mock(CommunityAccess.class);
            when(community.canReadContent(any(UUID.class), nullable(UUID.class)))
                    .thenAnswer(call -> communities.contains(call.getArgument(0)));
            var gate = new PostVisibility(privacy, visibility, accounts, customAudience, safety, community);
            var props = PropertiesFixture.defaults();
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            cursor = new SignedCursor(props, clock);
            service = new PostService(posts, entities, customAudience, mock(PostMediaRepository.class),
                    mock(PostEntityExtractor.class), privacy, visibility, gate, accounts,
                    mock(ViewerReactions.class), mock(MediaAccess.class), mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class), mock(PollService.class), mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), community, pages, clock, props, limits,
                    mock(HashtagStore.class), mock(SocialGraph.class), cursor,
                    new PostSchedulingProperties(true, null, null, 0, 0, null), mock(LinkGuard.class),
                    mock(ObjectProvider.class), mock(LinkPreviewStore.class), mock(LinkPreviewEnqueuer.class));
        }

        UUID community() {
            UUID id = UUID.randomUUID();
            communities.add(id);
            return id;
        }

        void post(UUID community, UUID id, Instant at, boolean unprojected) {
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,community_id,body,audience,created_at,updated_at)
                    VALUES (?,?,?,'Synthetic public community fixture','PUBLIC',?,?)
                    """, id, unprojected ? unprojectedAuthor : author, community,
                    java.sql.Timestamp.from(at), java.sql.Timestamp.from(at));
        }

        void bulkUnprojected(UUID community, int count) {
            List<Object[]> args = new ArrayList<>();
            for (int i = 0; i < count; i++) {
                args.add(new Object[]{UUID.randomUUID(), unprojectedAuthor, community,
                        java.sql.Timestamp.from(NOW), java.sql.Timestamp.from(NOW)});
            }
            jdbc.batchUpdate("""
                    INSERT INTO posts_post(id,author_id,community_id,body,audience,created_at,updated_at)
                    VALUES (?,?,?,'Synthetic public community fixture','PUBLIC',?,?)
                    """, args);
        }

        com.nexora.platform.pagination.Page<PostView> read(NexoraPrincipal actor, UUID community,
                                                           String token, int size) {
            return tx.execute(s -> service.communityTimelinePage(actor, community, token, size));
        }

        List<PostView> legacy(NexoraPrincipal actor, UUID community, Instant before, int size) {
            return tx.execute(s -> service.communityTimeline(actor, community, before, size));
        }

        @Override public void close() {
            for (UUID community : communities) jdbc.update("DELETE FROM posts_post WHERE community_id=?", community);
            emf.close();
        }
    }
}
