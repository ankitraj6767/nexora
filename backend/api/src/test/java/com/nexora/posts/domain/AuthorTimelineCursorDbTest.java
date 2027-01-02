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
import com.nexora.privacy.api.PrivacyDecision;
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

/** Actual author and own timeline with ordinary synthetic public posts. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class AuthorTimelineCursorDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void signedPublicAuthorTieContinuesWithoutChangingLegacy() {
        try (var f = new Fixture()) {
            long prefix = UUID.randomUUID().getMostSignificantBits();
            UUID first = new UUID(prefix, 300), second = new UUID(prefix, 200), third = new UUID(prefix, 100);
            f.post(f.author, first, NOW);
            f.post(f.author, second, NOW);
            f.post(f.author, third, NOW);
            var a = f.legacy(f.viewer, f.author, null, 2);
            assertThat(a).hasSize(2);
            assertThat(f.legacy(f.viewer, f.author, a.getLast().createdAt(), 2)).isEmpty();
            var p = f.read(f.viewer, null, 2);
            assertThat(p.items()).extracting(PostView::id).containsExactly(first, second);
            assertThat(p.totalCount()).isNull();
            var q = f.read(f.viewer, p.nextCursor(), 2);
            assertThat(q.items()).extracting(PostView::id).containsExactly(third);
            assertThat(q.nextCursor()).isNull();
            assertThat(f.read(f.viewer, p.nextCursor(), 2)).isEqualTo(q);
        }
    }

    @Test void signedOwnTieContinuesWithoutChangingLegacy() {
        try (var f = new Fixture()) {
            long prefix = UUID.randomUUID().getMostSignificantBits();
            UUID first = new UUID(prefix, 300), second = new UUID(prefix, 200), third = new UUID(prefix, 100);
            f.post(f.author, first, NOW);
            f.post(f.author, second, NOW);
            f.post(f.author, third, NOW);
            var a = f.legacy(f.owner, f.author, null, 2);
            assertThat(a).hasSize(2);
            assertThat(f.legacy(f.owner, f.author, a.getLast().createdAt(), 2)).isEmpty();
            var p = f.own(null, 2);
            assertThat(p.items()).extracting(PostView::id).containsExactly(first, second);
            assertThat(p.items()).allSatisfy(post -> assertThat(post.isOwn()).isTrue());
            assertThat(p.totalCount()).isNull();
            var q = f.own(p.nextCursor(), 2);
            assertThat(q.items()).extracting(PostView::id).containsExactly(third);
            assertThat(q.nextCursor()).isNull();
            assertThat(f.own(p.nextCursor(), 2)).isEqualTo(q);
        }
    }

    @Test void legacyDistinctTimesContinueNormally() {
        try (var f = new Fixture()) {
            UUID first = UUID.randomUUID(), second = UUID.randomUUID(), third = UUID.randomUUID();
            f.post(f.author, first, NOW);
            f.post(f.author, second, NOW.minusNanos(1000));
            f.post(f.author, third, NOW.minusNanos(2000));
            var a = f.legacy(f.viewer, f.author, null, 2);
            assertThat(a).extracting(PostView::id).containsExactly(first, second);
            assertThat(f.legacy(f.viewer, f.author, a.getLast().createdAt(), 2))
                    .extracting(PostView::id).containsExactly(third);
        }
    }

    @Test void anonymousPublicMicrosecondContinuationAndExactAuthor() {
        try (var f = new Fixture()) {
            UUID first = UUID.randomUUID(), second = UUID.randomUUID(), third = UUID.randomUUID();
            f.post(f.author, first, NOW);
            f.post(f.author, second, NOW.minusNanos(1000));
            f.post(f.author, third, NOW.minusNanos(2000));
            f.post(f.other, UUID.randomUUID(), NOW.plusSeconds(1));
            var a = f.read(null, null, 1);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first);
            var b = f.read(null, a.nextCursor(), 1);
            assertThat(b.items()).extracting(PostView::id).containsExactly(second);
            var c = f.read(null, b.nextCursor(), 1);
            assertThat(c.items()).extracting(PostView::id).containsExactly(third);
            assertThat(c.nextCursor()).isNull();
            assertThat(c.totalCount()).isNull();
        }
    }

    @Test void ownPublishedPageBylineAndPersonalPostArePreserved() {
        try (var f = new Fixture()) {
            UUID personal = UUID.randomUUID(), pagePost = UUID.randomUUID(), page = UUID.randomUUID();
            f.post(f.author, personal, NOW.minusSeconds(1));
            f.post(f.author, pagePost, NOW);
            f.jdbc.update("UPDATE posts_post SET author_page_id=? WHERE id=?", page, pagePost);
            when(f.pages.summaries(anyCollection())).thenReturn(Map.of(page,
                    new PageAccess.Summary(page, "synthetic-page", "Synthetic Page", "Creator", f.author,
                            null, "PUBLISHED", false, 0)));
            var a = f.own(null, 1);
            assertThat(a.items()).singleElement().satisfies(post -> {
                assertThat(post.id()).isEqualTo(pagePost);
                assertThat(post.isOwn()).isTrue();
                assertThat(post.authorId()).isNull();
                assertThat(post.authorHandle()).isNull();
                assertThat(post.authorPage().pageId()).isEqualTo(page);
            });
            var b = f.own(a.nextCursor(), 1);
            assertThat(b.items()).singleElement().satisfies(post -> {
                assertThat(post.id()).isEqualTo(personal);
                assertThat(post.isOwn()).isTrue();
                assertThat(post.authorId()).isEqualTo(f.author);
                assertThat(post.authorPage()).isNull();
            });
            assertThat(b.nextCursor()).isNull();
        }
    }

    @Test void ordinaryMissingSummaryWindowRecoversAndKeepsContinuation() {
        try (var f = new Fixture()) {
            f.bulk(50);
            UUID first = UUID.randomUUID(), second = UUID.randomUUID();
            f.post(f.author, first, NOW.minusSeconds(1));
            f.post(f.author, second, NOW.minusSeconds(2));
            when(f.accounts.findAllById(anyCollection()))
                    .thenReturn(List.of()).thenReturn(List.of(f.account));
            var a = f.read(f.viewer, null, 1);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first);
            var b = f.read(f.viewer, a.nextCursor(), 1);
            assertThat(b.items()).extracting(PostView::id).containsExactly(second);
            assertThat(b.nextCursor()).isNull();
        }
    }

    @Test void trueExhaustionAndBoundedUncertaintyDuringMissingSummary() {
        try (var f = new Fixture()) {
            f.bulk(PostService.AUTHOR_TIMELINE_SCAN_MAX);
            when(f.accounts.findAllById(anyCollection())).thenReturn(List.of());
            var a = f.read(f.viewer, null, 2);
            assertThat(a.items()).isEmpty();
            assertThat(a.nextCursor()).isNull();
            assertThat(a.totalCount()).isNull();
            f.post(f.author, UUID.randomUUID(), NOW.minusSeconds(1));
            assertThatThrownBy(() -> f.read(f.viewer, null, 2))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        }
    }

    @Test void shortVisiblePageCanContinueAfterOrdinarySummaryRecovery() {
        try (var f = new Fixture()) {
            f.bulk(PostService.AUTHOR_TIMELINE_SCAN_MAX);
            UUID older = UUID.randomUUID();
            f.post(f.author, older, NOW.minusSeconds(1));
            var calls = new java.util.concurrent.atomic.AtomicInteger();
            when(f.accounts.findAllById(anyCollection())).thenAnswer(call ->
                    calls.getAndIncrement() == 0 ? List.of(f.account) : List.of());
            var a = f.read(f.viewer, null, 100);
            assertThat(a.items()).hasSize(50);
            assertThat(a.nextCursor()).isNotBlank();
            when(f.accounts.findAllById(anyCollection())).thenReturn(List.of(f.account));
            var b = f.read(f.viewer, a.nextCursor(), 100);
            assertThat(b.items()).hasSize(100);
            assertThat(b.items()).extracting(PostView::id)
                    .doesNotContainAnyElementsOf(a.items().stream().map(PostView::id).toList());
            assertThat(b.nextCursor()).isNotBlank();
        }
    }

    @Test void ownArchivedPostAbsentAndExactFullPageEnds() {
        try (var f = new Fixture()) {
            UUID first = UUID.randomUUID(), second = UUID.randomUUID(), archived = UUID.randomUUID();
            f.post(f.author, first, NOW);
            f.post(f.author, second, NOW.minusSeconds(1));
            f.post(f.author, archived, NOW.plusSeconds(1));
            f.jdbc.update("UPDATE posts_post SET archived_at=? WHERE id=?", java.sql.Timestamp.from(NOW), archived);
            var a = f.own(null, 2);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first, second);
            assertThat(a.nextCursor()).isNull();
        }
    }

    private static NexoraPrincipal principal() {
        return principal(UUID.randomUUID());
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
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
        final NexoraPrincipal owner = principal(author);
        final AccountDirectory accounts = mock(AccountDirectory.class);
        final AccountDirectory.Account account = new AccountDirectory.Account(author, "fixture", "Fixture",
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW",
                null, false, false);
        final PageAccess pages = mock(PageAccess.class);
        final UUID other = UUID.randomUUID();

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
            when(accounts.findAllById(anyCollection())).thenReturn(List.of(account));
            when(accounts.findById(author)).thenReturn(Optional.of(account));
            var privacy = mock(PrivacyDecisionService.class);
            when(privacy.canViewProfile(any(), eq(author))).thenReturn(PrivacyDecision.allow());
            when(privacy.settingsOf(anyCollection())).thenReturn(Map.of(author, PrivacySettings.defaults(author, false)));
            when(privacy.relationshipFor(any(), eq(author))).thenAnswer(call -> {
                NexoraPrincipal reader = call.getArgument(0);
                return reader != null && author.equals(reader.userId())
                        ? Relationship.ownAccount(author) : Relationship.none(reader == null ? null : reader.userId(), author);
            });
            var visibility = new VisibilityEvaluator();
            var safety = mock(ContentSafety.class);
            var customAudience = mock(CustomAudienceMemberRepository.class);
            var community = mock(CommunityAccess.class);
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

        void post(UUID authorId, UUID id, Instant at) {
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,body,audience,created_at,updated_at)
                    VALUES (?,?,'Synthetic public author fixture','PUBLIC',?,?)
                    """, id, authorId, java.sql.Timestamp.from(at), java.sql.Timestamp.from(at));
        }

        void bulk(int count) {
            List<Object[]> args = new ArrayList<>();
            for (int i = 0; i < count; i++) {
                args.add(new Object[]{UUID.randomUUID(), author, java.sql.Timestamp.from(NOW),
                        java.sql.Timestamp.from(NOW)});
            }
            jdbc.batchUpdate("""
                    INSERT INTO posts_post(id,author_id,body,audience,created_at,updated_at)
                    VALUES (?,?,'Synthetic public author fixture','PUBLIC',?,?)
                    """, args);
        }

        com.nexora.platform.pagination.Page<PostView> read(NexoraPrincipal actor, String token, int size) {
            return tx.execute(s -> service.authorTimelinePage(actor, author, token, size));
        }

        com.nexora.platform.pagination.Page<PostView> own(String token, int size) {
            return tx.execute(s -> service.ownTimelinePage(owner, token, size));
        }

        List<PostView> legacy(NexoraPrincipal actor, UUID authorId, Instant before, int size) {
            return tx.execute(s -> service.authorTimeline(actor, authorId, before, size));
        }

        @Override public void close() {
            jdbc.update("DELETE FROM posts_post WHERE author_id IN (?,?)", author, other);
            emf.close();
        }
    }
}
