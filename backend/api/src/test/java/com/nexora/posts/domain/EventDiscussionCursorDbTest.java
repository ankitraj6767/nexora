package com.nexora.posts.domain;

import com.nexora.events.api.EventDiscussionStanding;
import com.nexora.events.api.EventHosts;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.EventDiscussionRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.testing.PropertiesFixture;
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

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual event discussion repository keysets; synthetic per-reader projection decisions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class EventDiscussionCursorDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void visibleRowsAcrossHiddenBoundaryAndTimestampTies() {
        try (var f = new Fixture()) {
            UUID event = f.event(), another = f.event();
            for (int i = 0; i < 55; i++) f.post(event, UUID.randomUUID(), NOW.plusSeconds(2), false);
            UUID first = new UUID(0, 400), withheld = new UUID(0, 300), second = new UUID(0, 200), third = new UUID(0, 100);
            f.post(event, first, NOW, true);
            f.post(event, withheld, NOW, false);
            f.post(event, second, NOW, true);
            f.post(event, third, NOW.minusNanos(1000), true);
            f.post(another, UUID.randomUUID(), NOW.plusSeconds(3), true);
            var a = f.thread(f.viewer, event, null, 2);
            assertThat(a.items()).extracting(PostView::id).containsExactly(first, second);
            assertThat(a.nextCursor()).isNotNull();
            var key = f.cursor.decode(a.nextCursor(), f.viewer.userId(), EventDiscussionService.ENDPOINT,
                    SignedCursor.filterHash(event)).orElseThrow();
            assertThat(key.lastId()).isEqualTo(second);
            assertThat(key.sortKey()).isEqualTo(NOW.toString());
            assertThatThrownBy(() -> f.thread(principal(), event, a.nextCursor(), 2))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> f.thread(f.viewer, another, a.nextCursor(), 2))
                    .isInstanceOf(NexoraException.class);
            var b = f.thread(f.viewer, event, a.nextCursor(), 2);
            assertThat(b.items()).extracting(PostView::id).containsExactly(third);
            assertThat(b.nextCursor()).isNull();
        }
    }

    @Test void boundedAllWithheldUnknownIsUnavailableAndTrueExhaustionEmpty() {
        try (var f = new Fixture()) {
            UUID event = f.event();
            f.bulkHidden(event, EventDiscussionService.SCAN_MAX + 1);
            assertThatThrownBy(() -> f.thread(f.viewer, event, null, 2))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
            f.jdbc.update("DELETE FROM posts_post WHERE event_id=?", event);
            f.bulkHidden(event, EventDiscussionService.SCAN_MAX);
            var empty = f.thread(f.viewer, event, null, 2);
            assertThat(empty.items()).isEmpty();
            assertThat(empty.nextCursor()).isNull();
        }
    }

    @Test void shortBoundedPageContinuesFromOnlyVisibleRow() {
        try (var f = new Fixture()) {
            UUID event = f.event();
            UUID visible = UUID.randomUUID();
            f.post(event, visible, NOW.plusSeconds(2), true);
            f.bulkHidden(event, EventDiscussionService.SCAN_MAX + 1);
            var page = f.thread(f.viewer, event, null, 2);
            assertThat(page.items()).extracting(PostView::id).containsExactly(visible);
            var key = f.cursor.decode(page.nextCursor(), f.viewer.userId(), EventDiscussionService.ENDPOINT,
                    SignedCursor.filterHash(event)).orElseThrow();
            assertThat(key.lastId()).isEqualTo(visible);
            assertThat(key.sortKey()).isEqualTo(NOW.plusSeconds(2).toString());
            assertThatThrownBy(() -> f.thread(f.viewer, event, page.nextCursor(), 2))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        }
    }

    @Test void unavailableEventReturnsNotFoundBeforeHydration() {
        try (var f = new Fixture()) {
            UUID event = f.event();
            when(f.visibility.eventStanding(event, f.viewer)).thenReturn(EventDiscussionStanding.HIDDEN);
            assertThatThrownBy(() -> f.thread(f.viewer, event, null, 2))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.EVENT_NOT_FOUND));
            verifyNoInteractions(f.hydration);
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
        final EventDiscussionService service;
        final SignedCursor cursor;
        final NexoraPrincipal viewer = principal();
        final UUID author = UUID.randomUUID();
        final List<UUID> ids = new ArrayList<>();
        final Map<UUID, PostView> readable = new HashMap<>();
        final PostVisibility visibility = mock(PostVisibility.class);
        final PostService hydration = mock(PostService.class);

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PostEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var threads = factory.getRepository(EventDiscussionRepository.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            cursor = new SignedCursor(PropertiesFixture.defaults(), clock);
            when(visibility.eventStanding(any(), any())).thenReturn(EventDiscussionStanding.READ);
            when(hydration.hydrateOrdered(any(), anyList())).thenAnswer(call -> {
                List<UUID> keys = call.getArgument(1);
                return keys.stream().map(readable::get).filter(Objects::nonNull).toList();
            });
            service = new EventDiscussionService(hydration, mock(PostRepository.class), threads, visibility,
                    cursor, mock(MediaAccess.class), mock(DomainEventPublisher.class), mock(RateLimiter.class),
                    clock, mock(EventHosts.class));
        }

        UUID event() {
            UUID id = UUID.randomUUID();
            ids.add(id);
            return id;
        }

        void post(UUID event, UUID id, Instant time, boolean visible) {
            jdbc.update("""
                    INSERT INTO posts_post(id,author_id,event_id,body,audience,allow_reshare,created_at,updated_at)
                    VALUES (?,?,?,'Synthetic fixture','PUBLIC',false,?,?)
                    """, id, author, event, java.sql.Timestamp.from(time), java.sql.Timestamp.from(time));
            if (visible) {
                PostView item = mock(PostView.class);
                when(item.id()).thenReturn(id);
                when(item.createdAt()).thenReturn(time);
                readable.put(id, item);
            }
        }

        void bulkHidden(UUID event, int count) {
            List<Object[]> args = new ArrayList<>();
            for (int i = 0; i < count; i++) args.add(new Object[]{UUID.randomUUID(), author, event,
                    java.sql.Timestamp.from(NOW), java.sql.Timestamp.from(NOW)});
            jdbc.batchUpdate("""
                    INSERT INTO posts_post(id,author_id,event_id,body,audience,allow_reshare,created_at,updated_at)
                    VALUES (?,?,?,'Synthetic fixture','PUBLIC',false,?,?)
                    """, args);
        }

        com.nexora.platform.pagination.Page<PostView> thread(NexoraPrincipal actor, UUID event, String token, int size) {
            return tx.execute(s -> service.thread(actor, event, token, size));
        }

        @Override public void close() {
            for (UUID id : ids) jdbc.update("DELETE FROM posts_post WHERE event_id=?", id);
            emf.close();
        }
    }
}
