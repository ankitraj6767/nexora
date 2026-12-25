package com.nexora.notifications.infrastructure;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.domain.NotificationEntity;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import static org.assertj.core.api.Assertions.assertThat;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class NotificationCursorDbTest {
    @Test void postgresKeysetPreservesTiesMicrosecondsRecipientAndTab() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(NotificationEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID(), other = UUID.randomUUID();
        Instant at = Instant.parse("2026-12-25T12:00:00.123456Z");
        var high = new UUID(1, 3); var mid = new UUID(1, 2); var low = new UUID(1, 1);
        // IDs are assigned per fixture; no actual accounts or events are used.
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var repository = new JpaRepositoryFactory(em).getRepository(NotificationRepository.class);
            UUID newer = UUID.randomUUID(), older = UUID.randomUUID(), foreign = UUID.randomUUID();
            tx.executeWithoutResult(status -> {
                em.persist(note(newer, owner, NotificationCategory.FOLLOW, at.plusNanos(1000)));
                em.persist(note(high, owner, NotificationCategory.FRIEND_REQUEST, at));
                em.persist(note(mid, owner, NotificationCategory.FOLLOW, at));
                em.persist(note(low, owner, NotificationCategory.FRIEND_REQUEST, at));
                em.persist(note(older, owner, NotificationCategory.FRIEND_REQUEST, at.minusNanos(1000)));
                em.persist(note(foreign, other, NotificationCategory.FRIEND_REQUEST, at));
            });
            tx.executeWithoutResult(status -> {
                assertThat(repository.findForRecipientFirstPage(owner, Limit.of(2)))
                        .extracting(NotificationEntity::getId).containsExactly(newer, high);
                assertThat(repository.findForRecipientAfterKey(owner, at, high, Limit.of(10)))
                        .extracting(NotificationEntity::getId).containsExactly(mid, low, older);
                assertThat(repository.findByCategoriesAfterKey(owner, List.of(NotificationCategory.FRIEND_REQUEST),
                        at, high, Limit.of(10))).extracting(NotificationEntity::getId).containsExactly(low, older);
            });
        } finally {
            ThrowawayPostgres.jdbc().update("DELETE FROM notifications_notification WHERE recipient_id IN (?, ?)", owner, other);
        }
    }

    private static NotificationEntity note(UUID id, UUID owner, NotificationCategory category, Instant at) {
        return new NotificationEntity(id, owner, category, null, null, null, null, at);
    }
}
