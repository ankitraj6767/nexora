package com.nexora.users.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import com.nexora.users.infrastructure.DataRequestAdminStore;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.DisplayName;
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
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.argThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

/** Real ledger rows only; no account contents, production storage or external participants. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("export claim and staff cancellation share the PostgreSQL row lock")
class DataExportClaimDbTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final String REASON = "Synthetic staff export cancellation";
    private static final UUID ACTOR = UUID.randomUUID();
    private static final NexoraPrincipal STAFF = new NexoraPrincipal(ACTOR, UUID.randomUUID(),
            Set.of(Role.ADMIN), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
            NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"),
            null, null, "en", "IN");

    @Test
    void committedStaffCancelWinsAgainstActualWorkerClaim() throws Exception {
        try (var fixture = new Fixture()) {
            UUID id = fixture.export();
            try (var executor = Executors.newSingleThreadExecutor()) {
                Future<Boolean> claim = fixture.tx.execute(status -> {
                    var receipt = fixture.admin.cancel(STAFF, id, REASON);
                    assertThat(receipt.id()).isEqualTo(id);
                    assertThat(receipt.status()).isEqualTo("CANCELLED");
                    assertThat(receipt.userId()).isEqualTo(fixture.owner);
                    assertThat(receipt.canCancel()).isFalse();
                    Future<Boolean> pending = executor.submit(() -> fixture.worker.claimInProgress(id, NOW));
                    awaitBlocked();
                    assertThat(pending.isDone()).isFalse();
                    return pending;
                });
                assertThat(claim.get(10, TimeUnit.SECONDS)).isFalse();
            }
            assertThat(fixture.status(id)).isEqualTo(DataRequestEntity.Status.CANCELLED);
            assertThat(fixture.worker.claimInProgress(id, NOW.plusSeconds(3600))).isFalse();
            verify(fixture.audit).record(argThat(entry ->
                    entry.actor().userId().equals(ACTOR) && entry.targetId().equals(id)
                            && entry.subjectUserId().equals(fixture.owner) && entry.reason().equals(REASON)
                            && entry.before().get("status").equals("VERIFIED")
                            && entry.after().get("status").equals("CANCELLED")));
            verifyNoMoreInteractions(fixture.audit);
        }
    }

    @Test
    void twoActualWorkerClaimsCanOnlyStartOneAndStaffCannotCancelIt() throws Exception {
        try (var fixture = new Fixture(); var executor = Executors.newFixedThreadPool(2)) {
            UUID id = fixture.export();
            Future<Boolean> first = executor.submit(() -> fixture.worker.claimInProgress(id, NOW));
            Future<Boolean> second = executor.submit(() -> fixture.worker.claimInProgress(id, NOW));
            assertThat(List.of(first.get(10, TimeUnit.SECONDS), second.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(fixture.status(id)).isEqualTo(DataRequestEntity.Status.IN_PROGRESS);
            assertThatThrownBy(() -> fixture.tx.execute(status -> fixture.admin.cancel(STAFF, id, REASON)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.CONFLICT));
            verifyNoMoreInteractions(fixture.audit);
            // Legitimate stale export resumes after the documented 20 minutes, not before.
            assertThat(fixture.worker.claimInProgress(id, NOW.plusSeconds(1200))).isFalse();
            assertThat(fixture.worker.claimInProgress(id, NOW.plusSeconds(1201))).isTrue();
            assertThat(fixture.worker.claimInProgress(id, NOW.plusSeconds(1201))).isFalse();
        }
    }

    @Test
    void terminalAndNonExportRowsAreNotClaims() {
        try (var fixture = new Fixture()) {
            UUID completed = fixture.export();
            UUID rejected = fixture.export();
            UUID deletion = UUID.randomUUID();
            fixture.tx.executeWithoutResult(status -> {
                fixture.requests.findByIdForUpdate(completed).orElseThrow().markCompleted(NOW, false);
                fixture.requests.findByIdForUpdate(rejected).orElseThrow().markFailed("Synthetic failure");
                fixture.requests.save(DataRequestEntity.deletion(deletion, fixture.owner, NOW));
            });
            assertThat(fixture.worker.claimInProgress(completed, NOW)).isFalse();
            assertThat(fixture.worker.claimInProgress(rejected, NOW)).isFalse();
            assertThat(fixture.worker.claimInProgress(deletion, NOW)).isFalse();
            assertThat(fixture.worker.claimInProgress(UUID.randomUUID(), NOW)).isFalse();
        }
    }

    private static void awaitBlocked() {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            // pg_stat_activity is cached in the observing transaction. Refresh each observation
            // so a worker that starts waiting after the first poll can be detected.
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity
                    WHERE pid <> pg_backend_pid() AND wait_event_type='Lock'
                      AND lower(query) LIKE '%privacy_data_request%'
                    """, Long.class);
            if (count != null && count > 0) {
                return;
            }
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError(e);
            }
        }
        throw new AssertionError("Claim never waited on the ledger row");
    }

    private static final class Fixture implements AutoCloseable {
        private final UUID owner = UUID.randomUUID();
        private final EntityManagerFactory emf;
        private final TransactionTemplate tx;
        private final DataRequestRepository requests;
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final DataRequestAdminService admin;
        private final DataExportWorker worker;

        private Fixture() {
            var dataSource = ThrowawayPostgres.dataSource();
            var config = new Configuration().addAnnotatedClass(DataRequestEntity.class);
            config.getProperties().put("hibernate.connection.datasource", dataSource);
            config.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = config.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(dataSource);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            requests = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf))
                    .getRepository(DataRequestRepository.class);
            admin = new DataRequestAdminService(requests, mock(DataRequestAdminStore.class), audit,
                    mock(SignedCursor.class), CLOCK);
            worker = new DataExportWorker(requests, List.of(), mock(TableExporter.class), new InMemoryObjectStorage(),
                    PropertiesFixture.defaults(), manager, new SimpleMeterRegistry(), mock(DomainEventPublisher.class),
                    CLOCK, mock(ExportPartStore.class), 1_048_576, 1_048_576);
        }

        UUID export() {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(status -> requests.save(DataRequestEntity.export(id, owner, NOW.minusSeconds(3600))));
            return id;
        }

        DataRequestEntity.Status status(UUID id) {
            return tx.execute(status -> requests.findById(id).orElseThrow().getStatus());
        }

        @Override
        public void close() {
            try {
                ThrowawayPostgres.jdbc().update("DELETE FROM privacy_data_request WHERE user_id = ?", owner);
            } finally {
                emf.close();
            }
        }
    }
}
