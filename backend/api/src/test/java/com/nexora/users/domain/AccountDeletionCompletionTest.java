package com.nexora.users.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.account.AccountTombstone;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.id.Uuid7;
import com.nexora.users.api.AccountLifecycleEvents;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.DeletionRecordStore;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The deletion saga's completion step: the request's terminal status and {@code users.UserDeleted} commit together
 * or not at all.
 *
 * <p>Before the fix, {@code complete} carried an inert {@code @Transactional(REQUIRES_NEW)} and was reached by
 * self-invocation, so it ran in auto-commit and {@code DomainEventPublisher} — which refuses to append without a
 * transaction — could not be called from it. These tests run the real publisher against a transaction manager that
 * models commit and rollback: writes made inside a transaction are only "persisted" on commit, so an assertion on
 * {@link UnitOfWorkTransactions#committed} is an assertion on what a database would hold afterwards.
 */
@DisplayName("account deletion: completion and UserDeleted are one transaction")
class AccountDeletionCompletionTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final UnitOfWorkTransactions transactions = new UnitOfWorkTransactions();
    private final DataRequestRepository requests = Mockito.mock(DataRequestRepository.class);
    private final OutboxEventRepository outbox = Mockito.mock(OutboxEventRepository.class);
    private final AccountTombstone tombstone = Mockito.mock(AccountTombstone.class);
    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final AtomicInteger eraseCalls = new AtomicInteger();
    private final UUID userId = Uuid7.generate();
    private final UUID requestId = Uuid7.generate();
    private final Instant requestedAt = NOW.minus(DataRequestEntity.DELETION_GRACE);
    private DataRequestEntity request;
    private DataRequestEntity lastSaved;
    private AccountDeletionWorker worker;

    /**
     * A fresh entity carrying only the last <em>committed</em> status — what a new persistence context would load.
     * Returning one shared instance would leak an in-memory mutation from a rolled-back transaction into the next
     * one, which a database never does.
     */
    private Optional<DataRequestEntity> load() {
        DataRequestEntity fresh = DataRequestEntity.deletion(requestId, userId, requestedAt);
        String status = transactions.committed().stream()
                .filter(write -> write.startsWith("request:"))
                .reduce((first, second) -> second)
                .map(write -> write.substring("request:".length()))
                .orElse(null);
        if (status != null) {
            switch (DataRequestEntity.Status.valueOf(status)) {
                case IN_PROGRESS -> fresh.markInProgress(NOW);
                case COMPLETED -> fresh.markCompleted(NOW, false);
                case PARTIALLY_FULFILLED -> fresh.markCompleted(NOW, true);
                case CANCELLED -> fresh.cancel();
                default -> { }
            }
        }
        return Optional.of(fresh);
    }

    @BeforeEach
    void setUp() {
        request = DataRequestEntity.deletion(requestId, userId, requestedAt);
        when(requests.findByIdForUpdate(requestId)).thenAnswer(call -> load());

        // Every write is recorded against the transaction it happened in, with the state it wrote.
        when(requests.save(any(DataRequestEntity.class))).thenAnswer(call -> {
            DataRequestEntity saved = call.getArgument(0);
            lastSaved = saved;
            transactions.write("request:" + saved.getStatus());
            return saved;
        });
        when(outbox.save(any(OutboxEvent.class))).thenAnswer(call -> {
            OutboxEvent row = call.getArgument(0);
            transactions.write("outbox:" + row.getEventType(), row);
            return row;
        });

        AccountErasure participant = new AccountErasure() {
            @Override
            public String participantName() {
                return "test";
            }

            @Override
            public int order() {
                return 0;
            }

            @Override
            public java.util.Set<String> tablesCovered() {
                return java.util.Set.of();
            }

            @Override
            public Result erase(UUID id) {
                eraseCalls.incrementAndGet();
                return Result.of(3);
            }
        };

        worker = new AccountDeletionWorker(requests, List.of(participant), tombstone,
                Mockito.mock(DeletionRecordStore.class), Mockito.mock(NotificationPreferenceService.class),
                new DomainEventPublisher(outbox, json, clock), transactions, new SimpleMeterRegistry(), clock);
    }

    @Test
    @DisplayName("a completed deletion commits the COMPLETED status and one UserDeleted, ids only, together")
    void completionAppendsUserDeleted() throws Exception {
        worker.process(request);

        assertThat(transactions.committedTransactions()).anySatisfy(tx -> assertThat(tx)
                .containsExactly("request:COMPLETED", "outbox:" + AccountLifecycleEvents.UserDeleted.TYPE));
        assertThat(transactions.rollbacks).isZero();

        OutboxEvent row = transactions.committedRows().stream()
                .filter(OutboxEvent.class::isInstance).map(OutboxEvent.class::cast)
                .findFirst().orElseThrow();
        assertThat(row.getAggregateId()).isEqualTo(userId);
        assertThat(row.getAggregateType()).isEqualTo("account");
        assertThat(row.getSchemaVersion()).isEqualTo(1);
        assertThat(row.getActorId()).as("a scheduled saga has no actor").isNull();

        JsonNode payload = json.readTree(row.getPayload());
        assertThat(payload.get("userId").asText()).isEqualTo(userId.toString());
        assertThat(payload.get("requestId").asText()).isEqualTo(request.getId().toString());
        assertThat(payload.get("partial").asBoolean()).isFalse();
        List<String> fields = new ArrayList<>();
        payload.fieldNames().forEachRemaining(fields::add);
        assertThat(fields).containsExactlyInAnyOrder(
                "eventId", "userId", "requestId", "partial", "completedAt", "occurredAt");
    }

    @Test
    @DisplayName("an outbox failure rolls back the status change too, and the request stays resumable")
    void outboxFailureRollsBackBoth() {
        when(outbox.save(any(OutboxEvent.class))).thenAnswer(call -> {
            transactions.write("outbox:attempted");
            throw new IllegalStateException("outbox unavailable");
        });

        worker.process(request);

        assertThat(transactions.rollbacks).isEqualTo(1);
        assertThat(transactions.committed())
                .as("neither the terminal status nor the event may survive the rolled-back transaction")
                .doesNotContain("request:COMPLETED", "request:PARTIALLY_FULFILLED", "outbox:attempted")
                .noneMatch(write -> write.startsWith("outbox:"));
        // The only committed writes are IN_PROGRESS (start) and the failure note, both non-terminal, so
        // resumeStalled will pick the request up and try the completion again.
        assertThat(transactions.committed()).containsExactly("request:IN_PROGRESS", "request:IN_PROGRESS");
        assertThat(lastSaved.getFailureReason()).contains("Completion failed");
    }

    @Test
    @DisplayName("a failure at commit loses both writes, never just one")
    void commitFailureLosesBoth() {
        transactions.failCommitWhen = tx -> tx.contains("outbox:" + AccountLifecycleEvents.UserDeleted.TYPE);

        worker.process(request);

        assertThat(transactions.committed()).noneMatch(write -> write.startsWith("outbox:"))
                .doesNotContain("request:COMPLETED");
    }

    @Test
    @DisplayName("cancellation after the due queue read wins without running a destructive participant")
    void cancelledCandidateDoesNotErase() {
        transactions.write("request:CANCELLED");

        worker.process(request);

        assertThat(transactions.committed()).containsExactly("request:CANCELLED");
        assertThat(eraseCalls.get()).isZero();
        verifyNoInteractions(tombstone, outbox);
    }

    @Test
    @DisplayName("another worker's fresh claim is not taken over")
    void freshlyClaimedCandidateDoesNotEraseAgain() {
        transactions.write("request:IN_PROGRESS");

        worker.process(request);

        assertThat(transactions.committed()).containsExactly("request:IN_PROGRESS");
        assertThat(eraseCalls.get()).isZero();
        verifyNoInteractions(tombstone, outbox);
    }

    @Test
    @DisplayName("a missing or not-yet-due row cannot authorize erasure")
    void missingOrNotDueCandidateDoesNotErase() {
        when(requests.findByIdForUpdate(requestId)).thenReturn(Optional.empty());
        worker.process(request);
        when(requests.findByIdForUpdate(requestId))
                .thenReturn(Optional.of(DataRequestEntity.deletion(requestId, userId, NOW)));
        worker.process(request);

        assertThat(transactions.committed()).isEmpty();
        assertThat(eraseCalls.get()).isZero();
        verifyNoInteractions(tombstone, outbox);
    }

    @Test
    @DisplayName("a genuinely stale claim still resumes and completes")
    void staleClaimResumes() {
        DataRequestEntity stalled = DataRequestEntity.deletion(requestId, userId, requestedAt);
        stalled.markInProgress(NOW.minusSeconds(31 * 60L));
        when(requests.findByIdForUpdate(requestId)).thenReturn(Optional.of(stalled))
                .thenAnswer(call -> load());

        worker.process(stalled);

        assertThat(eraseCalls.get()).isEqualTo(1);
        assertThat(transactions.committed()).containsExactly(
                "request:IN_PROGRESS", "request:COMPLETED", "outbox:" + AccountLifecycleEvents.UserDeleted.TYPE);
    }

    @Test
    @DisplayName("an already-terminal request announces nothing a second time")
    void terminalRequestIsNotReannounced() {
        transactions.write("request:COMPLETED"); // committed by an earlier pass (auto-commit in this fake)

        worker.complete(requestId, userId, NOW, false);

        assertThat(transactions.committed()).containsExactly("request:COMPLETED");
    }

    @Test
    @DisplayName("the completion body refuses to publish outside a transaction — the bug the template fixes")
    void completionBodyNeedsATransaction() {
        assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
        assertThatThrownBy(() -> worker.completeAndAnnounce(requestId, userId, NOW, false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("outside a transaction");
    }

    /**
     * A transaction manager with a unit of work: writes are buffered per transaction and only reach
     * {@link #committed} on commit. Opens real Spring transactions, so
     * {@link TransactionSynchronizationManager#isActualTransactionActive} is true inside them exactly as it is with a
     * JDBC transaction manager.
     */
    static final class UnitOfWorkTransactions extends AbstractPlatformTransactionManager {

        private final List<List<String>> committedTx = new ArrayList<>();
        private final List<Object> committedRows = new ArrayList<>();
        private final ArrayList<Tx> open = new ArrayList<>();
        int rollbacks;
        java.util.function.Predicate<List<String>> failCommitWhen = tx -> false;

        static final class Tx {
            final List<String> writes = new ArrayList<>();
            final List<Object> rows = new ArrayList<>();
        }

        void write(String what) {
            write(what, null);
        }

        void write(String what, Object row) {
            if (open.isEmpty()) {
                // Auto-commit: what the inert @Transactional used to give.
                committedTx.add(List.of(what));
                return;
            }
            Tx tx = open.get(open.size() - 1);
            tx.writes.add(what);
            if (row != null) {
                tx.rows.add(row);
            }
        }

        List<List<String>> committedTransactions() {
            return committedTx;
        }

        List<String> committed() {
            return committedTx.stream().flatMap(List::stream).toList();
        }

        List<Object> committedRows() {
            return committedRows;
        }

        @Override
        protected Object doGetTransaction() {
            return new Tx();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
            open.add((Tx) transaction);
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) throws TransactionException {
            Tx tx = (Tx) status.getTransaction();
            open.remove(tx);
            if (failCommitWhen.test(tx.writes)) {
                rollbacks++;
                throw new org.springframework.transaction.TransactionSystemException("commit failed");
            }
            if (!tx.writes.isEmpty()) {
                committedTx.add(List.copyOf(tx.writes));
            }
            committedRows.addAll(tx.rows);
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) throws TransactionException {
            open.remove((Tx) status.getTransaction());
            rollbacks++;
        }
    }
}
