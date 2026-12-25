package com.nexora.users.infrastructure;

import com.nexora.testing.ThrowawayPostgres;
import com.nexora.users.domain.DataRequestEntity;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.SQLException;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Real PostgreSQL row locks for the two contenders in the deletion state transition. No account,
 * media, erasure worker or external service is involved; only synthetic deletion ledger rows.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("deletion claim and cancellation row locks (PostgreSQL)")
class DataRequestDeletionLockDbTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    @Test
    void ownerCancellationAndWorkerClaimLockTheSameCurrentRow() {
        var dataSource = ThrowawayPostgres.dataSource();
        var configuration = new Configuration().addAnnotatedClass(DataRequestEntity.class);
        configuration.getProperties().put("hibernate.connection.datasource", dataSource);
        configuration.setProperty("hibernate.hbm2ddl.auto", "validate");

        UUID owner = UUID.randomUUID();
        UUID cancelledId = UUID.randomUUID();
        UUID claimedId = UUID.randomUUID();
        try (EntityManagerFactory emf = configuration.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(dataSource);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            EntityManager em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var requests = new JpaRepositoryFactory(em).getRepository(DataRequestRepository.class);

            tx.executeWithoutResult(status -> em.persist(
                    DataRequestEntity.deletion(cancelledId, owner, NOW.minus(DataRequestEntity.DELETION_GRACE))));

            // The owner's transaction wins. A separate worker connection must be unable to acquire its
            // claim lock until the owner's cancellation has committed.
            tx.executeWithoutResult(status -> {
                var current = requests.findOpenDeletionForUpdate(owner).orElseThrow();
                assertThat(current.getId()).isEqualTo(cancelledId);
                assertThat(current.isCancellable()).isTrue();
                expectLockContention(() -> tx.executeWithoutResult(other -> {
                    shortLockTimeout(em);
                    requests.findByIdForUpdate(cancelledId).orElseThrow();
                }));
                current.cancel();
                requests.save(current);
            });
            tx.executeWithoutResult(status ->
                    assertThat(requests.findByIdForUpdate(cancelledId).orElseThrow().getStatus())
                            .isEqualTo(DataRequestEntity.Status.CANCELLED));

            tx.executeWithoutResult(status -> em.persist(
                    DataRequestEntity.deletion(claimedId, owner, NOW.minus(DataRequestEntity.DELETION_GRACE))));

            // Reverse the winner: the owner must wait while the worker commits its claim, and then
            // see IN_PROGRESS instead of the stale cancellable state selected before the lock.
            tx.executeWithoutResult(status -> {
                var current = requests.findByIdForUpdate(claimedId).orElseThrow();
                assertThat(current.isGraceElapsed(NOW)).isTrue();
                expectLockContention(() -> tx.executeWithoutResult(other -> {
                    shortLockTimeout(em);
                    requests.findOpenDeletionForUpdate(owner).orElseThrow();
                }));
                current.markInProgress(NOW);
                requests.save(current);
            });
            tx.executeWithoutResult(status -> {
                var current = requests.findOpenDeletionForUpdate(owner).orElseThrow();
                assertThat(current.getId()).isEqualTo(claimedId);
                assertThat(current.getStatus()).isEqualTo(DataRequestEntity.Status.IN_PROGRESS);
                assertThat(current.isCancellable()).isFalse();
            });
        } finally {
            ThrowawayPostgres.jdbc().update("DELETE FROM privacy_data_request WHERE id IN (?, ?)",
                    cancelledId, claimedId);
        }
    }

    @Test
    void uniqueIndexRejectsConcurrentOpenDeletionButAllowsHistoryExportsAndOtherAccounts() {
        var jdbc = ThrowawayPostgres.jdbc();
        var tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        UUID owner = UUID.randomUUID();
        UUID anotherOwner = UUID.randomUUID();
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();

        try {
            tx.executeWithoutResult(status -> {
                insertRequest(first, owner, "DELETION", "VERIFIED");
                expectLockContention(() -> tx.executeWithoutResult(other -> {
                    jdbc.execute("SET LOCAL lock_timeout = '250ms'");
                    insertRequest(second, owner, "DELETION", "VERIFIED");
                }));
            });
            assertThatThrownBy(() -> insertRequest(second, owner, "DELETION", "VERIFIED"))
                    .isInstanceOf(DuplicateKeyException.class);

            jdbc.update("UPDATE privacy_data_request SET status = 'CANCELLED' WHERE id = ?", first);
            insertRequest(second, owner, "DELETION", "VERIFIED");
            insertRequest(UUID.randomUUID(), owner, "EXPORT", "VERIFIED");
            insertRequest(UUID.randomUUID(), owner, "EXPORT", "VERIFIED");
            insertRequest(UUID.randomUUID(), anotherOwner, "DELETION", "IN_PROGRESS");

            assertThat(jdbc.queryForObject("""
                    SELECT COUNT(*) FROM privacy_data_request WHERE user_id = ?
                    """, Long.class, owner)).isEqualTo(4L);
        } finally {
            jdbc.update("DELETE FROM privacy_data_request WHERE user_id IN (?, ?)", owner, anotherOwner);
        }
    }

    private static void insertRequest(UUID id, UUID owner, String type, String status) {
        ThrowawayPostgres.jdbc().update("""
                INSERT INTO privacy_data_request (id, user_id, request_type, status)
                VALUES (?, ?, ?, ?)
                """, id, owner, type, status);
    }

    private static void shortLockTimeout(EntityManager em) {
        em.createNativeQuery("SET LOCAL lock_timeout = '250ms'").executeUpdate();
    }

    private static void expectLockContention(Runnable competingTransaction) {
        var executor = Executors.newSingleThreadExecutor();
        var future = executor.submit(competingTransaction);
        try {
            assertThatThrownBy(() -> future.get(10, TimeUnit.SECONDS))
                    .isInstanceOf(ExecutionException.class)
                    .satisfies(failure -> {
                        Throwable cause = failure;
                        boolean lockTimeout = false;
                        while (cause != null) {
                            if (cause instanceof SQLException sql && "55P03".equals(sql.getSQLState())) {
                                lockTimeout = true;
                                break;
                            }
                            cause = cause.getCause();
                        }
                        assertThat(lockTimeout).as("PostgreSQL lock_not_available").isTrue();
                    });
        } finally {
            future.cancel(true);
            executor.shutdownNow();
        }
    }
}
