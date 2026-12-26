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

/** Actual page post tuple keyset and normal projection with synthetic content labels and owner facts. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageTimelineCursorDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void stableVisibleTieContinuationAndExactPageBylineWithoutOperator() {
        try (var f = new Fixture()) {
            UUID page = f.page(), other = f.page();
            for (int i = 0; i < 55; i++) f.post(page, UUID.randomUUID(), NOW.plusSeconds(2), true);
            long prefix = UUID.randomUUID().getMostSignificantBits();
            UUID first = new UUID(prefix, 400), hidden = new UUID(prefix, 300),
                    second = new UUID(prefix, 200), third = new UUID(prefix, 100);
            f.post(page, first, NOW, false);
            f.post(page, hidden, NOW, true);
            f.post(page, second, NOW, false);
            f.post(page, third, NOW.minusNanos(1000), false);
            f.post(other, UUID.randomUUID(), NOW.plusSeconds(3), false);
            var a = f.read(f.viewer, page, null, 2);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first, second);
            assertThat(a.items()).allSatisfy(item -> {
                assertThat(item.authorPage().pageId()).isEqualTo(page);
                assertThat(item.authorId()).isNull();
                assertThat(item.authorHandle()).isNull();
            });
            var decoded = f.cursor.decode(a.nextCursor(), f.viewer.userId(), PostService.PAGE_TIMELINE_ENDPOINT,
                    SignedCursor.filterHash(page)).orElseThrow();
            assertThat(decoded.lastId()).isEqualTo(second);
            assertThat(decoded.sortKey()).isEqualTo(NOW.toString());
            assertThatThrownBy(() -> f.read(principal(), page, a.nextCursor(), 2)).isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> f.read(f.viewer, other, a.nextCursor(), 2)).isInstanceOf(NexoraException.class);
            var b = f.read(f.viewer, page, a.nextCursor(), 2);
            assertThat(b.items()).extracting(PostView::id).containsExactly(third);
            assertThat(b.nextCursor()).isNull();
            assertThat(f.tx.<List<PostView>>execute(s -> f.service.pageTimeline(f.viewer, other, null, 20)))
                    .singleElement().satisfies(post -> assertThat(post.authorPage().pageId()).isEqualTo(other));
        }
    }

    @Test void allHiddenAtBoundIsUnknownUnlessActualExhaustion() {
        try (var f = new Fixture()) {
            UUID page = f.page();
            f.bulkHidden(page, PostService.PAGE_TIMELINE_SCAN_MAX + 1);
            code(ErrorCode.DEPENDENCY_UNAVAILABLE, () -> f.read(f.viewer, page, null, 2));
            f.jdbc.update("DELETE FROM posts_post WHERE author_page_id=?", page);
            f.bulkHidden(page, PostService.PAGE_TIMELINE_SCAN_MAX);
            var empty = f.read(f.viewer, page, null, 2);
            assertThat(empty.items()).isEmpty();
            assertThat(empty.nextCursor()).isNull();
        }
    }

    @Test void shortPageCursorNeverUsesHiddenTailAndContinuesHonestly() {
        try (var f = new Fixture()) {
            UUID page = f.page(), visible = UUID.randomUUID();
            f.post(page, visible, NOW.plusSeconds(2), false);
            f.bulkHidden(page, PostService.PAGE_TIMELINE_SCAN_MAX + 1);
            var a = f.read(f.viewer, page, null, 2);
            assertThat(a.items()).extracting(PostView::id).containsExactly(visible);
            var decoded = f.cursor.decode(a.nextCursor(), f.viewer.userId(), PostService.PAGE_TIMELINE_ENDPOINT,
                    SignedCursor.filterHash(page)).orElseThrow();
            assertThat(decoded.lastId()).isEqualTo(visible);
            assertThat(decoded.sortKey()).isEqualTo(NOW.plusSeconds(2).toString());
            code(ErrorCode.DEPENDENCY_UNAVAILABLE, () -> f.read(f.viewer, page, a.nextCursor(), 2));
        }
    }

    @Test void unavailablePageAndLostProjectionNeverReturnBody() {
        try (var f = new Fixture()) {
            UUID page = f.page();
            f.post(page, UUID.randomUUID(), NOW, false);
            when(f.pages.summaries(anyCollection())).thenReturn(Map.of());
            code(ErrorCode.PAGE_NOT_FOUND, () -> f.read(f.viewer, page, null, 2));
            when(f.pages.summary(page)).thenReturn(Optional.empty());
            code(ErrorCode.PAGE_NOT_FOUND, () -> f.read(f.viewer, page, null, 2));
            code(ErrorCode.PAGE_NOT_FOUND, () -> f.read(f.viewer, UUID.randomUUID(), null, 2));
        }
    }

    private static void code(ErrorCode expected, Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(expected));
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
        final Set<UUID> hidden = new HashSet<>();
        final Map<UUID, PageAccess.Summary> pageFacts = new HashMap<>();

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
            when(safety.labelsFor(eq(ContentSafety.ContentType.POST), anyCollection())).thenAnswer(call -> {
                Collection<UUID> ids = call.getArgument(1);
                Map<UUID, ContentSafety.Label> labels = new HashMap<>();
                for (UUID id : ids) if (hidden.contains(id)) labels.put(id,
                        new ContentSafety.Label("REMOVED", true, false, false, List.of(), null));
                return labels;
            });
            var customAudience = mock(CustomAudienceMemberRepository.class);
            var community = mock(CommunityAccess.class);
            var gate = new PostVisibility(privacy, visibility, accounts, customAudience, safety, community);
            var props = PropertiesFixture.defaults();
            var limits = mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            cursor = new SignedCursor(props, clock);
            when(pages.summary(any())).thenAnswer(call -> Optional.ofNullable(pageFacts.get(call.getArgument(0))));
            when(pages.summaries(anyCollection())).thenAnswer(call -> {
                Collection<UUID> ids = call.getArgument(0);
                Map<UUID, PageAccess.Summary> result = new HashMap<>();
                for (UUID id : ids) if (pageFacts.containsKey(id)) result.put(id, pageFacts.get(id));
                return result;
            });
            service = new PostService(posts, entities, customAudience, mock(PostMediaRepository.class),
                    mock(PostEntityExtractor.class), privacy, visibility, gate, accounts,
                    mock(ViewerReactions.class), mock(MediaAccess.class), mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class), mock(PollService.class), mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), community, pages, clock, props, limits,
                    mock(HashtagStore.class), mock(SocialGraph.class), cursor,
                    new PostSchedulingProperties(true, null, null, 0, 0, null), mock(LinkGuard.class),
                    mock(ObjectProvider.class), mock(LinkPreviewStore.class), mock(LinkPreviewEnqueuer.class));
        }

        UUID page() {
            UUID id = UUID.randomUUID();
            pageFacts.put(id, new PageAccess.Summary(id, "fixture-"+id, "Fixture", "Creator", author, null,
                    "PUBLISHED", false, 0));
            return id;
        }

        void post(UUID page, UUID id, Instant at, boolean withheld) {
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,author_page_id,body,audience,created_at,updated_at)
                    VALUES (?,?,?,'Synthetic page fixture','PUBLIC',?,?)
                    """, id, author, page, java.sql.Timestamp.from(at), java.sql.Timestamp.from(at));
            if (withheld) hidden.add(id);
        }

        void bulkHidden(UUID page, int count) {
            List<Object[]> args = new ArrayList<>();
            for (int i=0;i<count;i++) {
                UUID id=UUID.randomUUID(); hidden.add(id);
                args.add(new Object[]{id,author,page,java.sql.Timestamp.from(NOW),java.sql.Timestamp.from(NOW)});
            }
            jdbc.batchUpdate("""
                    INSERT INTO posts_post(id,author_id,author_page_id,body,audience,created_at,updated_at)
                    VALUES (?,?,?,'Synthetic page fixture','PUBLIC',?,?)
                    """, args);
        }

        com.nexora.platform.pagination.Page<PostView> read(NexoraPrincipal actor, UUID page, String token, int size) {
            return tx.execute(s -> service.pageTimelinePage(actor, page, token, size));
        }

        @Override public void close() {
            for (UUID page : pageFacts.keySet()) jdbc.update("DELETE FROM posts_post WHERE author_page_id=?", page);
            emf.close();
        }
    }
}
