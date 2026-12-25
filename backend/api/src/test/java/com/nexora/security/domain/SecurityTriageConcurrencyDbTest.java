package com.nexora.security.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.security.infrastructure.AccountRiskStore;
import com.nexora.security.infrastructure.SecuritySignalStore;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.mockito.ArgumentCaptor;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.argThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;

/** Actual synthetic signal rows only, with no detector, scorer, real account or external service. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("security triage locks the current signal and audits actual transitions (PostgreSQL)")
class SecurityTriageConcurrencyDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final String NOTE = "Synthetic staff triage first";
    private static final String OTHER_NOTE = "Synthetic second staff triage";

    @Test
    void duplicateOutcomeWaitsForCurrentRowAndDoesNotRepeatAuditOrMarkStale() throws Exception {
        try (var f = new Fixture(true); var executor = Executors.newSingleThreadExecutor()) {
            Future<SecurityReviewService.SignalView> contender = f.tx.execute(status -> {
                var first = f.service.triage(f.first, f.signal, "ACKNOWLEDGED", NOTE);
                assertThat(first.status()).isEqualTo("ACKNOWLEDGED");
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.service.triage(f.second, f.signal, "ACKNOWLEDGED", OTHER_NOTE)));
                awaitWait();
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            var replay = contender.get(10, TimeUnit.SECONDS);
            assertThat(replay.triagedBy()).isEqualTo(f.first.userId());
            assertThat(replay.triageNote()).isEqualTo(NOTE);
            assertThat(f.read().triagedBy()).isEqualTo(f.first.userId());
            assertThat(f.stale()).isTrue();
            verify(f.risk).markStale(List.of(f.owner));
            verifyNoMoreInteractions(f.risk);
            verify(f.audit).record(argThat(entry ->
                    entry.actor().userId().equals(f.first.userId()) && entry.targetId().equals(f.signal)
                            && entry.subjectUserId().equals(f.owner) && entry.reason().equals(NOTE)
                            && entry.action().equals("security.signal.acknowledged")
                            && entry.before().get("status").equals("OPEN")
                            && entry.after().get("status").equals("ACKNOWLEDGED")));
            verifyNoMoreInteractions(f.audit);
        }
    }

    @Test
    void oppositeOutcomeAfterLockUsesActualPriorStatusAndPreservesExistingPolicy() throws Exception {
        try (var f = new Fixture(true); var executor = Executors.newSingleThreadExecutor()) {
            Future<SecurityReviewService.SignalView> contender = f.tx.execute(status -> {
                f.service.triage(f.first, f.signal, "ACKNOWLEDGED", NOTE);
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.service.triage(f.second, f.signal, "DISMISSED", OTHER_NOTE)));
                awaitWait();
                return waiting;
            });
            var dismissed = contender.get(10, TimeUnit.SECONDS);
            assertThat(dismissed.status()).isEqualTo("DISMISSED");
            assertThat(dismissed.triagedBy()).isEqualTo(f.second.userId());
            assertThat(dismissed.triageNote()).isEqualTo(OTHER_NOTE);
            assertThat(f.read()).isEqualTo(dismissed);
            assertThat(f.stale()).isTrue();
            verify(f.risk, times(2)).markStale(List.of(f.owner));
            var entries = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(f.audit, times(2)).record(entries.capture());
            assertThat(entries.getAllValues()).satisfiesExactly(
                    first -> {
                        assertThat(first.before()).containsEntry("status", "OPEN");
                        assertThat(first.after()).containsEntry("status", "ACKNOWLEDGED");
                        assertThat(first.actor().userId()).isEqualTo(f.first.userId());
                    },
                    second -> {
                        assertThat(second.before()).containsEntry("status", "ACKNOWLEDGED");
                        assertThat(second.after()).containsEntry("status", "DISMISSED");
                        assertThat(second.actor().userId()).isEqualTo(f.second.userId());
                    });
            // Re-acknowledging a later dismissed signal is still a legitimate action.
            assertThat(f.tx.execute(status -> f.service.triage(f.first, f.signal, "ACKNOWLEDGED", NOTE)).status())
                    .isEqualTo("ACKNOWLEDGED");
        }
    }

    @Test
    void nonAccountSignalNeverCreatesRiskAndMissingSignalNeverAudits() {
        try (var f = new Fixture(false)) {
            assertThatThrownBy(() -> f.tx.execute(status ->
                    f.service.triage(f.first, UUID.randomUUID(), "DISMISSED", NOTE)))
                    .isInstanceOfSatisfying(NexoraException.class, error -> assertThat(error.code()).isEqualTo(ErrorCode.NOT_FOUND));
            verifyNoInteractions(f.audit, f.risk);
            var receipt = f.tx.execute(status -> f.service.triage(f.first, f.signal, "DISMISSED", NOTE));
            assertThat(receipt.subjectUserId()).isNull();
            assertThat(receipt.status()).isEqualTo("DISMISSED");
            verifyNoInteractions(f.risk);
            verify(f.audit).record(argThat(entry -> entry.targetId().equals(f.signal)
                    && entry.subjectUserId() == null && entry.actor().userId().equals(f.first.userId())));
        }
    }

    private static void awaitWait() {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                      AND wait_event_type='Lock' AND lower(query) LIKE '%security_signal%'
                    """, Long.class);
            if (count != null && count > 0) return;
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError(e);
            }
        }
        throw new AssertionError("Competing reviewer never waited for the signal row");
    }

    private static NexoraPrincipal operator() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.OPERATIONS_ADMIN), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        private final UUID signal = UUID.randomUUID(), owner = UUID.randomUUID();
        private final NexoraPrincipal first = operator(), second = operator();
        private final TransactionTemplate tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        private final SecuritySignalStore signals = new SecuritySignalStore(ThrowawayPostgres.jdbc(), new ObjectMapper());
        private final AccountRiskStore risk = spy(new AccountRiskStore(ThrowawayPostgres.jdbc()));
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final SecurityReviewService service = new SecurityReviewService(signals, risk, audit,
                mock(SignedCursor.class), CLOCK);
        Fixture(boolean account) {
            tx.executeWithoutResult(status -> signals.upsert(signal, "ACCOUNT_SECURITY_CHANGE",
                    account ? owner : null, account ? null : new byte[32], 0.5, "synthetic-test",
                    Map.of("kind", "fixture"), null, 1, NOW.minusSeconds(60), NOW.minusSeconds(60), null));
        }
        SecurityReviewService.SignalView read() { return service.read(signal); }
        boolean stale() {
            return Boolean.TRUE.equals(ThrowawayPostgres.jdbc().queryForObject(
                    "SELECT stale FROM security_account_risk WHERE user_id=?", Boolean.class, owner));
        }
        @Override public void close() {
            ThrowawayPostgres.jdbc().update("DELETE FROM security_signal WHERE id=?", signal);
            ThrowawayPostgres.jdbc().update("DELETE FROM security_account_risk WHERE user_id=?", owner);
        }
    }
}
