package com.nexora.security.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.security.infrastructure.LinkReputationStore;
import com.nexora.testing.ThrowawayPostgres;
import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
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
class LinkReputationConcurrencyDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Instant FUTURE = NOW.plusSeconds(3600);
    private static final String NOTE = "Synthetic domain entry only";

    @Test
    void canonicalDuplicatesSerializeAndOnlyOneCreateAudits() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<LinkReputationService.Entry> contender = f.tx.execute(status -> {
                f.service.create(f.first, "https://WWW." + f.domain + "/path", "SUSPICIOUS", NOTE, FUTURE);
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.service.create(f.second, f.domain, "ALLOWED", NOTE, null)));
                awaitWait("pg_advisory_xact_lock");
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            assertThatThrownBy(() -> contender.get(10, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(NexoraException.class)
                    .cause().isInstanceOfSatisfying(NexoraException.class,
                            ex -> assertThat(ex.code()).isEqualTo(ErrorCode.CONFLICT));
            assertThat(f.store.findByDomain(f.domain)).hasValueSatisfying(row -> {
                assertThat(row.verdict()).isEqualTo("SUSPICIOUS");
                assertThat(row.createdBy()).isEqualTo(f.first.userId());
            });
            verify(f.audit, times(1)).record(argThat(entry ->
                    entry.action().equals("security.link-reputation.created")));
        }
    }

    @Test
    void editAndDeleteSerializeAndDeleteAuditsCommittedPriorState() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            var created = f.create();
            Future<Void> contender = f.tx.execute(status -> {
                f.service.update(f.first, created.id(), "ALLOWED", NOTE, null, true);
                var waiting = executor.submit(() -> {
                    f.tx.executeWithoutResult(other -> f.service.delete(f.second, created.id(), NOTE));
                    return (Void) null;
                });
                awaitWait("FOR UPDATE");
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            contender.get(10, TimeUnit.SECONDS);
            assertThat(f.store.find(created.id())).isEmpty();
            verify(f.audit).record(argThat(entry -> entry.action().equals("security.link-reputation.deleted")
                    && entry.actor().userId().equals(f.second.userId())
                    && entry.before().get("verdict").equals("ALLOWED")
                    && entry.before().get("expiresAt").equals("") && entry.after().isEmpty()));
        }
    }

    @Test
    void duplicateDeleteAndStaleEditCannotRecordFalseSuccess() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            var created = f.create();
            Future<Void> contender = f.tx.execute(status -> {
                f.service.delete(f.first, created.id(), NOTE);
                var waiting = executor.submit(() -> {
                    f.tx.executeWithoutResult(other -> f.service.delete(f.second, created.id(), NOTE));
                    return (Void) null;
                });
                awaitWait("FOR UPDATE");
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            assertThatThrownBy(() -> contender.get(10, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(NexoraException.class)
                    .cause().isInstanceOfSatisfying(NexoraException.class,
                            ex -> assertThat(ex.code()).isEqualTo(ErrorCode.NOT_FOUND));
            assertThatThrownBy(() -> f.tx.execute(status ->
                    f.service.update(f.second, created.id(), "ALLOWED", NOTE, null, true)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            ex -> assertThat(ex.code()).isEqualTo(ErrorCode.NOT_FOUND));
            assertThat(f.store.find(created.id())).isEmpty();
            verify(f.audit, times(1)).record(argThat(entry -> entry.action().equals("security.link-reputation.deleted")));
            verify(f.audit, times(0)).record(argThat(entry -> entry.action().equals("security.link-reputation.updated")));
        }
    }

    private static void awaitWait(String queryFragment) {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                      AND wait_event_type='Lock' AND query LIKE ?
                    """, Long.class, "%" + queryFragment + "%");
            if (count != null && count > 0) return;
            try { Thread.sleep(20); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
        }
        throw new AssertionError("Competing synthetic link write never waited on the ledger");
    }

    private static NexoraPrincipal operator() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.ADMIN), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "webauthn"), NOW, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        private final String domain = "synthetic-" + UUID.randomUUID() + ".example";
        private final NexoraPrincipal first = operator(), second = operator();
        private final LinkReputationStore store = new LinkReputationStore(ThrowawayPostgres.jdbc());
        private final TransactionTemplate tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final LinkReputationService service = new LinkReputationService(store, audit, mock(SignedCursor.class),
                mock(MeterRegistry.class), Clock.fixed(NOW, ZoneOffset.UTC));

        LinkReputationService.Entry create() {
            return tx.execute(status -> service.create(first, domain, "SUSPICIOUS", NOTE, FUTURE));
        }

        @Override public void close() {
            ThrowawayPostgres.jdbc().update("DELETE FROM security_link_reputation WHERE domain=?", domain);
        }
    }
}
