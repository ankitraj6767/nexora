package com.nexora.security.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.AccountStanding;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.NexoraPrincipal.TrustLevel;
import com.nexora.platform.security.PrincipalLoader;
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
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.argThat;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

/** Synthetic account IDs and real disposable PostgreSQL rows. Principal invalidation is mocked; no scorer runs. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("trust override expiry and staff writes cannot erase newer decisions (PostgreSQL)")
class TrustOverrideConcurrencyDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Instant FUTURE = NOW.plusSeconds(3600);
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final String NOTE = "Synthetic trust override first actor";
    private static final String OTHER_NOTE = "Synthetic trust override second actor";

    @Test
    void staleExpirySelectionCannotDeleteAJustRenewedFutureOverride() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            f.seedExpired();
            var selected = new CountDownLatch(1);
            var renewed = new CountDownLatch(1);
            doAnswer(invocation -> {
                @SuppressWarnings("unchecked")
                List<UUID> actual = (List<UUID>) invocation.callRealMethod();
                assertThat(actual).contains(f.user);
                selected.countDown();
                assertThat(renewed.await(10, TimeUnit.SECONDS)).isTrue();
                return List.of(f.user);
            }).when(f.store).expiredOverrides(NOW, 100);
            Future<Integer> worker = executor.submit(() -> f.tx.execute(status -> f.service.expireOverrides(100)));
            try {
                assertThat(selected.await(10, TimeUnit.SECONDS)).isTrue();
                var receipt = f.tx.execute(status -> f.service.override(f.first, f.user, TrustLevel.T2, FUTURE, NOTE));
                assertThat(receipt.override().expiresAt()).isEqualTo(FUTURE);
                verify(f.principals).invalidate(f.user);
            } finally {
                renewed.countDown();
            }
            assertThat(worker.get(10, TimeUnit.SECONDS)).isZero();
            assertThat(f.store.liveOverride(f.user, NOW)).hasValueSatisfying(row -> {
                assertThat(row.trustLevel()).isEqualTo("T2");
                assertThat(row.expiresAt()).isEqualTo(FUTURE);
                assertThat(row.setBy()).isEqualTo(f.first.userId());
            });
            verifyNoMoreInteractions(f.principals);
            verify(f.audit).record(argThat(entry -> entry.actor().userId().equals(f.first.userId())
                    && entry.before().get("trustLevel").equals("T1") && entry.after().get("trustLevel").equals("T2")));
        }
    }

    @Test
    void staffFirstOverrideAndCompetingOverrideSerializeEvenWithoutPreviousRow() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<AccountRiskService.RiskView> contender = f.tx.execute(status -> {
                var first = f.service.override(f.first, f.user, TrustLevel.T0, FUTURE, NOTE);
                assertThat(first.override().previousLevel()).isEqualTo("T1");
                verifyNoInteractions(f.principals);
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.service.override(f.second, f.user, TrustLevel.T2, FUTURE, OTHER_NOTE)));
                awaitWait();
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            var receipt = contender.get(10, TimeUnit.SECONDS);
            assertThat(receipt.effectiveLevel()).isEqualTo("T2");
            assertThat(receipt.override().previousLevel()).isEqualTo("T0");
            assertThat(receipt.override().setBy()).isEqualTo(f.second.userId());
            var entries = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(f.audit, times(2)).record(entries.capture());
            assertThat(entries.getAllValues()).satisfiesExactly(first -> {
                assertThat(first.before()).containsEntry("trustLevel", "T1");
                assertThat(first.after()).containsEntry("trustLevel", "T0");
            }, second -> {
                assertThat(second.before()).containsEntry("trustLevel", "T0");
                assertThat(second.after()).containsEntry("trustLevel", "T2");
            });
            verify(f.principals, times(2)).invalidate(f.user);
        }
    }

    @Test
    void clearWaitsForNewOverrideAndAuditsTheActualLevelItCleared() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<AccountRiskService.RiskView> contender = f.tx.execute(status -> {
                f.service.override(f.first, f.user, TrustLevel.T0, FUTURE, NOTE);
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.service.clearOverride(f.second, f.user, OTHER_NOTE)));
                awaitWait();
                return waiting;
            });
            var cleared = contender.get(10, TimeUnit.SECONDS);
            assertThat(cleared.override()).isNull();
            assertThat(cleared.effectiveLevel()).isEqualTo("T1");
            verify(f.audit).record(argThat(entry -> entry.action().equals("security.trust-level.override-cleared")
                    && entry.actor().userId().equals(f.second.userId())
                    && entry.before().get("trustLevel").equals("T0")
                    && entry.after().get("trustLevel").equals("COMPUTED")));
            verify(f.principals, times(2)).invalidate(f.user);
        }
    }

    @Test
    void realExpiryInvalidatesOnlyAfterCommitAndRollbackDoesNotEvict() {
        try (var f = new Fixture()) {
            f.seedExpired();
            // Limit worker's live query to this fixture's ID, never any other synthetic test's rows.
            doAnswer(invocation -> {
                @SuppressWarnings("unchecked")
                List<UUID> actual = (List<UUID>) invocation.callRealMethod();
                return actual.stream().filter(f.user::equals).toList();
            }).when(f.store).expiredOverrides(NOW, 100);
            f.tx.executeWithoutResult(status -> {
                assertThat(f.service.expireOverrides(100)).isEqualTo(1);
                verifyNoInteractions(f.principals);
                status.setRollbackOnly();
            });
            assertThat(f.store.expiredOverrides(NOW, 100)).contains(f.user);
            verifyNoInteractions(f.principals);
            f.tx.executeWithoutResult(status -> {
                assertThat(f.service.expireOverrides(100)).isEqualTo(1);
                verifyNoInteractions(f.principals);
            });
            verify(f.principals).invalidate(f.user);
            assertThat(f.store.expiredOverrides(NOW, 100)).doesNotContain(f.user);
            Integer remaining = f.tx.execute(status -> f.service.expireOverrides(100));
            assertThat(remaining).isZero();
            verifyNoMoreInteractions(f.principals);
            verifyNoInteractions(f.audit);
        }
    }

    @Test
    void overrideAndClearRollbackNeverPublishCacheInvalidation() {
        try (var f = new Fixture()) {
            f.tx.executeWithoutResult(status -> {
                f.service.override(f.first, f.user, TrustLevel.T0, FUTURE, NOTE);
                verifyNoInteractions(f.principals);
                status.setRollbackOnly();
            });
            assertThat(f.store.liveOverride(f.user, NOW)).isEmpty();
            verifyNoInteractions(f.principals);
            f.tx.execute(status -> f.service.override(f.first, f.user, TrustLevel.T0, FUTURE, NOTE));
            verify(f.principals).invalidate(f.user);
            clearInvocations(f.principals);
            f.tx.executeWithoutResult(status -> {
                f.service.clearOverride(f.first, f.user, NOTE);
                verifyNoInteractions(f.principals);
                status.setRollbackOnly();
            });
            assertThat(f.store.liveOverride(f.user, NOW)).isPresent();
            verifyNoInteractions(f.principals);
        }
    }

    private static void awaitWait() {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                      AND wait_event_type='Lock' AND wait_event='advisory'
                      AND query LIKE '%pg_advisory_xact_lock%'
                    """, Long.class);
            if (count != null && count > 0) return;
            try { Thread.sleep(20); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
        }
        throw new AssertionError("Competing staff trust write never waited for the per-account lock");
    }

    private static NexoraPrincipal operator() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.ADMIN), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "webauthn"), NOW, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        private final UUID user = UUID.randomUUID();
        private final NexoraPrincipal first = operator(), second = operator();
        private final AccountRiskStore store = spy(new AccountRiskStore(ThrowawayPostgres.jdbc()));
        private final TransactionTemplate tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        private final AccountDirectory accounts = mock(AccountDirectory.class);
        private final PrincipalLoader principals = mock(PrincipalLoader.class);
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final AccountRiskService service = new AccountRiskService(store, mock(SecuritySignalStore.class),
                mock(AccountStanding.class), accounts, principals, audit, RiskProperties.defaults(),
                new ObjectMapper(), CLOCK);

        Fixture() {
            when(accounts.findById(user)).thenReturn(Optional.of(new AccountDirectory.Account(user, "synthetic",
                    "Synthetic", NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "en", "Asia/Kolkata", "IN", "IN", false, false)));
            // Stored computation prevents any scorer path on staff view reads.
            tx.executeWithoutResult(status -> store.save(user, 0, "T1", "[]", 0, NOW));
        }

        void seedExpired() {
            tx.executeWithoutResult(status -> store.upsertOverride(user, "T0", "Synthetic expired override",
                    first.userId(), NOW.minusSeconds(3600), NOW, "T1"));
        }

        @Override public void close() {
            ThrowawayPostgres.jdbc().update("DELETE FROM security_trust_override WHERE user_id=?", user);
            ThrowawayPostgres.jdbc().update("DELETE FROM security_account_risk WHERE user_id=?", user);
        }
    }
}
