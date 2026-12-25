package com.nexora.admin.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.infrastructure.AnnouncementStore;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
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
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class AnnouncementConcurrencyDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Instant FUTURE = NOW.plusSeconds(86_400);
    private static final String NOTE = "Synthetic staff-only scheduled fixture";

    @Test
    void withdrawnRowCannotBeEditedByPreviouslyWaitingWriter() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<AnnouncementService.StaffView> contender = f.tx.execute(status -> {
                f.service.withdraw(f.first, f.id, NOTE);
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.service.update(f.second, f.id, patch("Stale synthetic edit", null))));
                awaitWait();
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            assertThatThrownBy(() -> contender.get(10, TimeUnit.SECONDS)).hasCauseInstanceOf(NexoraException.class)
                    .cause().isInstanceOfSatisfying(NexoraException.class,
                            ex -> assertThat(ex.code()).isEqualTo(ErrorCode.CONFLICT));
            var row = f.service.read(f.id);
            assertThat(row.title()).isEqualTo(NOTE);
            assertThat(row.status()).isEqualTo("WITHDRAWN");
            assertThat(row.updatedBy()).isEqualTo(f.first.userId());
            verify(f.audit, times(0)).record(argThat(entry -> entry.action().equals("admin.announcement.updated")));
            verify(f.audit).record(argThat(entry -> entry.action().equals("admin.announcement.withdrawn")));
        }
    }

    @Test
    void duplicateWithdrawalPreservesFirstActorAndAudit() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<Void> contender = f.tx.execute(status -> {
                f.service.withdraw(f.first, f.id, NOTE);
                var waiting = executor.submit(() -> {
                    f.tx.executeWithoutResult(other -> f.service.withdraw(f.second, f.id, NOTE));
                    return (Void) null;
                });
                awaitWait();
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            contender.get(10, TimeUnit.SECONDS);
            var row = f.service.read(f.id);
            assertThat(row.withdrawnAt()).isEqualTo(NOW);
            assertThat(row.updatedBy()).isEqualTo(f.first.userId());
            verify(f.audit, times(1)).record(argThat(entry -> entry.action().equals("admin.announcement.withdrawn")));
        }
    }

    @Test
    void partialEditsMergeAfterLockAndPreserveCommittedFieldsAndActualPriorAudit() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<AnnouncementService.StaffView> contender = f.tx.execute(status -> {
                f.service.update(f.first, f.id, patch("New synthetic title", "WARNING"));
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.service.update(f.second, f.id, patch(null, "INFO"))));
                awaitWait();
                return waiting;
            });
            var row = contender.get(10, TimeUnit.SECONDS);
            assertThat(row.title()).isEqualTo("New synthetic title");
            assertThat(row.severity()).isEqualTo("INFO");
            assertThat(row.status()).isEqualTo("SCHEDULED");
            assertThat(row.target().platforms()).containsExactly("admin");
            assertThat(row.startsAt()).isEqualTo(FUTURE);
            verify(f.audit).record(argThat(entry -> entry.action().equals("admin.announcement.updated")
                    && entry.actor().userId().equals(f.second.userId())
                    && entry.before().get("severity").equals("WARNING")
                    && entry.after().get("severity").equals("INFO")));
        }
    }

    private static AnnouncementService.Draft patch(String title, String severity) {
        return new AnnouncementService.Draft(title, null, severity, null, null, null, false, null);
    }

    private static void awaitWait() {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                      AND wait_event_type='Lock' AND query LIKE '%admin_announcement%FOR UPDATE%'
                    """, Long.class);
            if (count != null && count > 0) return;
            try { Thread.sleep(20); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
        }
        throw new AssertionError("Competing synthetic announcement action did not wait on the row");
    }

    private static NexoraPrincipal operator() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.ADMIN), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "webauthn"), NOW, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        private final NexoraPrincipal first = operator(), second = operator();
        private final AnnouncementStore store = new AnnouncementStore(ThrowawayPostgres.jdbc());
        private final TransactionTemplate tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final AnnouncementService service = new AnnouncementService(store, mock(AccountDirectory.class),
                audit, mock(SignedCursor.class), new ObjectMapper(), Clock.fixed(NOW, ZoneOffset.UTC));
        private final UUID id;
        Fixture() {
            var receipt = tx.execute(status -> service.create(first, new AnnouncementService.Draft(
                    NOTE, NOTE, "INFO", new AnnouncementService.Target(List.of("admin"), List.of(), List.of()),
                    FUTURE, null, false, true)));
            assertThat(receipt.status()).isEqualTo("SCHEDULED");
            id = receipt.id();
        }
        @Override public void close() {
            ThrowawayPostgres.jdbc().update("DELETE FROM admin_announcement WHERE id=?", id);
        }
    }
}
