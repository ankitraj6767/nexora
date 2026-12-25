package com.nexora.notifications.infrastructure;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.domain.NotificationEntity;
import com.nexora.notifications.domain.NotificationUnreadCounter;
import com.nexora.platform.cache.InMemoryCache;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.socialgraph.domain.BlockEntity;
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
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class NotificationUnreadBadgeDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    @Test void bidirectionalSnapshotDeduplicatesAndMarkAllSharesVisibleAggregateBeforePurge() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(NotificationEntity.class).addAnnotatedClass(BlockEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID(), blocked = UUID.randomUUID(), incoming = UUID.randomUUID();
        UUID allowed = UUID.randomUUID(), other = UUID.randomUUID();
        UUID systemId = UUID.randomUUID();
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var notifications = factory.getRepository(NotificationRepository.class);
            var blocks = factory.getRepository(BlockRepository.class);
            var graph = graph(blocks);
            var counter = new NotificationUnreadCounter(notifications, graph,
                    new InMemoryCache(new ObjectMapper(), Clock.fixed(NOW, ZoneOffset.UTC)));

            tx.executeWithoutResult(status -> {
                em.persist(new NotificationEntity(systemId, owner, NotificationCategory.SECURITY_ALERT, null, null, null, null, NOW));
                em.persist(note(owner, blocked));
                em.persist(note(owner, incoming));
                em.persist(note(owner, allowed));
                em.persist(note(other, blocked));
            });
            assertThat(tx.<Long>execute(s -> counter.cached(owner))).isEqualTo(4L);
            tx.executeWithoutResult(s -> {
                em.persist(new BlockEntity(UUID.randomUUID(), owner, blocked, NOW));
                em.persist(new BlockEntity(UUID.randomUUID(), blocked, owner, NOW));
                em.persist(new BlockEntity(UUID.randomUUID(), incoming, owner, NOW));
            });
            var snapshot = tx.execute(s -> graph.blockSnapshot(owner));
            assertThat(snapshot.complete()).isTrue();
            assertThat(snapshot.accountIds()).containsExactlyInAnyOrder(blocked, incoming);
            // A still-warm raw count differs from the current block snapshot, before any outbox purge.
            assertThat(tx.<Long>execute(s -> counter.cached(owner))).isEqualTo(2L);
            assertThat(tx.<Long>execute(s -> counter.fresh(owner))).isEqualTo(2L);
            assertThat(tx.<Integer>execute(s -> counter.markVisibleRead(owner, NOW.plusSeconds(1)))).isEqualTo(2);
            assertThat(tx.<Long>execute(s -> notifications.countUnread(owner))).isEqualTo(2L);
            assertThat(tx.<Long>execute(s -> counter.fresh(owner))).isZero();
            assertThat(tx.<Long>execute(s -> notifications.countUnread(other))).isOne();

            // Only one reciprocal edge removed: block still exists. Then remove both directions.
            tx.executeWithoutResult(s -> blocks.delete(owner, blocked));
            assertThat(tx.<Long>execute(s -> counter.fresh(owner))).isZero();
            tx.executeWithoutResult(s -> blocks.delete(blocked, owner));
            assertThat(tx.<Long>execute(s -> counter.cached(owner))).isOne();
            assertThat(tx.execute(s -> notifications.findOwned(systemId, owner)).orElseThrow().isRead()).isTrue();
        } finally {
            var jdbc = ThrowawayPostgres.jdbc();
            jdbc.update("DELETE FROM notifications_notification WHERE recipient_id IN (?, ?)", owner, other);
            jdbc.update("DELETE FROM socialgraph_block WHERE blocker_id=? OR blocked_id=?", owner, owner);
        }
    }

    @Test void boundedBlockSnapshotRejectsTruncationRatherThanReturningAnUnsafeFilter() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(BlockEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID();
        var jdbc = ThrowawayPostgres.jdbc();
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var blocks = new JpaRepositoryFactory(em).getRepository(BlockRepository.class);
            var graph = graph(blocks);
            tx.executeWithoutResult(s -> {
                for (int i = 0; i < 501; i++) em.persist(new BlockEntity(UUID.randomUUID(), owner, UUID.randomUUID(), NOW));
            });
            var snapshot = tx.execute(s -> graph.blockSnapshot(owner));
            assertThat(snapshot.complete()).isFalse();
            assertThat(snapshot.accountIds()).isEmpty();
            var notes = mock(NotificationRepository.class);
            var counter = new NotificationUnreadCounter(notes, graph, null);
            assertThatThrownBy(() -> tx.execute(s -> counter.fresh(owner))).isInstanceOfSatisfying(NexoraException.class,
                    ex -> assertThat(ex.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
            org.mockito.Mockito.verifyNoInteractions(notes);
        } finally {
            jdbc.update("DELETE FROM socialgraph_block WHERE blocker_id=?", owner);
        }
    }

    private static NotificationEntity note(UUID owner, UUID actor) {
        return new NotificationEntity(UUID.randomUUID(), owner, NotificationCategory.FOLLOW, actor, "USER", actor, null, NOW);
    }

    private static SocialGraphService graph(BlockRepository blocks) {
        return new SocialGraphService(blocks, mock(FollowRepository.class), mock(FriendshipRepository.class),
                mock(CloseFriendRepository.class), mock(RestrictRepository.class), mock(MuteRepository.class),
                mock(FriendRequestRepository.class), Clock.fixed(NOW, ZoneOffset.UTC), mock(GraphCounterStore.class));
    }
}
