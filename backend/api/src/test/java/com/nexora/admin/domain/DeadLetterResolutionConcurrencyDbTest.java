package com.nexora.admin.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.infrastructure.DeadLetterAdminStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DeadLetterEvent;
import com.nexora.platform.event.DeadLetterEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.ThrowawayPostgres;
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

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.argThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;

/** Actual row locks on synthetic outbox and ledger rows only. No drain worker or real handler runs. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("DLQ outbox-first replay and ledger resolution are atomic (PostgreSQL)")
class DeadLetterResolutionConcurrencyDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final String NOTE = "Synthetic first operator resolution";
    private static final String SECOND_NOTE = "Synthetic competing operator";

    @Test
    void discardWinsAndQueuedReplayCannotResetOutboxOrOverwriteLedger() throws Exception {
        try (var f = new Fixture(true); var executor = Executors.newSingleThreadExecutor()) {
            Future<DeadLetterQueueService.Entry> contender = f.tx.execute(status -> {
                var receipt = f.service.discard(f.first, f.id, NOTE);
                assertThat(receipt.resolutionNote()).isEqualTo("DISCARDED: " + NOTE);
                var waiting = executor.submit(() -> f.tx.execute(other -> f.service.replay(f.second, f.id, SECOND_NOTE)));
                awaitWait("platform_dead_letter_event");
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            assertConflict(contender);
            assertThat(f.attempts()).isEqualTo(5);
            f.assertResolution("DISCARDED: " + NOTE, f.first);
            f.assertAudit("admin.dead-letter.discarded", f.first);
        }
    }

    @Test
    void replayWinsAndConcurrentDiscardCannotOverwriteItsReceipt() throws Exception {
        try (var f = new Fixture(true); var executor = Executors.newSingleThreadExecutor()) {
            Future<DeadLetterQueueService.Entry> contender = f.tx.execute(status -> {
                var receipt = f.service.replay(f.first, f.id, NOTE);
                assertThat(receipt.resolutionNote()).isEqualTo("REPLAYED: " + NOTE);
                var waiting = executor.submit(() -> f.tx.execute(other -> f.service.discard(f.second, f.id, SECOND_NOTE)));
                awaitWait("platform_dead_letter_event");
                return waiting;
            });
            assertConflict(contender);
            assertThat(f.attempts()).isZero();
            assertThat(ThrowawayPostgres.jdbc().queryForObject(
                    "SELECT last_error FROM platform_outbox_event WHERE id=?", String.class, f.event)).isNull();
            f.assertResolution("REPLAYED: " + NOTE, f.first);
            f.assertAudit("admin.dead-letter.replayed", f.first);
        }
    }

    @Test
    void replayWaitsForActualOutboxLockBeforeTouchingLedgerAndRechecksPublishedState() throws Exception {
        try (var f = new Fixture(true); var executor = Executors.newSingleThreadExecutor()) {
            Future<DeadLetterQueueService.Entry> contender = f.tx.execute(status -> {
                // A synthetic transaction holds the outbox row in the same order as the drain worker.
                assertThat(f.store.lockOutbox(f.event)).isTrue();
                var waiting = executor.submit(() -> f.tx.execute(other -> f.service.replay(f.second, f.id, SECOND_NOTE)));
                awaitWait("platform_outbox_event");
                // Ledger must remain free for the outbox holder. No handler is invoked.
                f.requests.findByIdForUpdate(f.id).orElseThrow();
                ThrowawayPostgres.jdbc().update("UPDATE platform_outbox_event SET published_at=? WHERE id=?",
                        Timestamp.from(NOW), f.event);
                return waiting;
            });
            assertConflict(contender);
            assertThat(f.attempts()).isEqualTo(5);
            assertThat(f.entry().resolvedAt()).isNull();
            verifyNoInteractions(f.audit);
        }
    }

    @Test
    void legacyResolveAndDiscardShareLedgerLockAndCannotReplaceFirstNote() throws Exception {
        try (var f = new Fixture(false); var executor = Executors.newSingleThreadExecutor()) {
            Future<DeadLetterQueueService.Entry> contender = f.tx.execute(status -> {
                f.service.resolve(f.first, f.id, NOTE);
                var waiting = executor.submit(() -> f.tx.execute(other -> f.service.discard(f.second, f.id, SECOND_NOTE)));
                awaitWait("platform_dead_letter_event");
                return waiting;
            });
            assertConflict(contender);
            f.assertResolution(NOTE, f.first);
            verifyNoInteractions(f.audit); // Legacy route records its audit outside the service.
        }
    }

    @Test
    void missingOutboxRefusesReplayButAllowsDiscardWithoutReset() {
        try (var f = new Fixture(false)) {
            assertThatThrownBy(() -> f.tx.execute(status -> f.service.replay(f.first, f.id, NOTE)))
                    .isInstanceOfSatisfying(NexoraException.class, error -> assertThat(error.code()).isEqualTo(ErrorCode.CONFLICT));
            assertThat(f.entry().resolvedAt()).isNull();
            verifyNoInteractions(f.audit);
            f.tx.execute(status -> f.service.discard(f.first, f.id, NOTE));
            f.assertResolution("DISCARDED: " + NOTE, f.first);
            f.assertAudit("admin.dead-letter.discarded", f.first);
        }
    }

    private static void assertConflict(Future<?> contender) {
        assertThatThrownBy(() -> contender.get(10, TimeUnit.SECONDS))
                .isInstanceOf(ExecutionException.class).hasCauseInstanceOf(NexoraException.class)
                .satisfies(error -> assertThat(((NexoraException) error.getCause()).code()).isEqualTo(ErrorCode.CONFLICT));
    }

    private static void awaitWait(String table) {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                      AND wait_event_type='Lock' AND lower(query) LIKE ?
                    """, Long.class, "%" + table + "%");
            if (count != null && count > 0) return;
            try { Thread.sleep(20); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
        }
        throw new AssertionError("Competing transaction never waited on " + table);
    }

    private static NexoraPrincipal operator() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.OPERATIONS_ADMIN), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        private final UUID id = UUID.randomUUID(), event = UUID.randomUUID(), aggregate = UUID.randomUUID();
        private final NexoraPrincipal first = operator(), second = operator();
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final DeadLetterAdminStore store = new DeadLetterAdminStore(ThrowawayPostgres.jdbc());
        private final EntityManagerFactory emf;
        private final TransactionTemplate tx;
        private final DeadLetterEventRepository requests;
        private final DeadLetterQueueService service;

        Fixture(boolean outbox) {
            var dataSource = ThrowawayPostgres.dataSource();
            var config = new Configuration().addAnnotatedClass(DeadLetterEvent.class);
            config.getProperties().put("hibernate.connection.datasource", dataSource);
            config.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = config.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(dataSource);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            requests = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf))
                    .getRepository(DeadLetterEventRepository.class);
            service = new DeadLetterQueueService(requests, CLOCK, store, audit,
                    mock(SignedCursor.class), new ObjectMapper());
            tx.executeWithoutResult(status -> {
                if (outbox) {
                    // The disposable DB has partitions around its real clock. No runtime handler matches
                    // this deliberately synthetic event type, and this fixture never runs the drain worker.
                    ThrowawayPostgres.jdbc().update("""
                            INSERT INTO platform_outbox_event
                              (id, aggregate_type, aggregate_id, event_type, payload, attempts, last_error)
                            VALUES (?, 'Synthetic', ?, 'Synthetic.DlqTest', '{}'::jsonb, 5, 'fixture')
                            """, event, aggregate);
                }
                requests.save(new DeadLetterEvent(id, event, "synthetic-handler", "Synthetic.DlqTest",
                        "Synthetic", aggregate, "{}", "fixture", (short) 5, NOW));
            });
        }

        int attempts() {
            return ThrowawayPostgres.jdbc().queryForObject(
                    "SELECT attempts FROM platform_outbox_event WHERE id=?", Integer.class, event);
        }
        DeadLetterQueueService.Entry entry() { return tx.execute(status -> service.read(id).entry()); }
        void assertResolution(String note, NexoraPrincipal actor) {
            var receipt = entry();
            assertThat(receipt.resolutionNote()).isEqualTo(note);
            assertThat(receipt.resolvedBy()).isEqualTo(actor.userId());
            assertThat(receipt.resolvedAt()).isEqualTo(NOW);
        }
        void assertAudit(String action, NexoraPrincipal actor) {
            verify(audit).record(argThat(entry -> entry.actor().userId().equals(actor.userId())
                    && entry.targetId().equals(id) && entry.action().equals(action)
                    && entry.reason().equals(NOTE)));
            verifyNoMoreInteractions(audit);
        }
        @Override public void close() {
            try {
                ThrowawayPostgres.jdbc().update("DELETE FROM platform_dead_letter_event WHERE id=?", id);
                ThrowawayPostgres.jdbc().update("DELETE FROM platform_outbox_event WHERE id=?", event);
            } finally { emf.close(); }
        }
    }
}
