package com.nexora.featureflags.domain;

import com.nexora.featureflags.infrastructure.RuntimeConfigStore;
import com.nexora.platform.config.RuntimeSettingContributor;
import com.nexora.platform.config.RuntimeSettingDefinition;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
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
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

/** Synthetic catalogue names only, actual disposable PostgreSQL. Redis publication is a local mock. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("runtime-config CAS, first write and reverted history version (PostgreSQL)")
class RuntimeConfigCasDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final String REASON = "Synthetic config receipt in throwaway database";

    @Test
    void firstWriteSerializesAnAbsentRowAndRejectsStaleExpectedZero() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<RuntimeConfigService.Setting> competing = f.tx.execute(status -> {
                var first = f.a.write(f.actor, f.key, "10", 0, REASON);
                assertThat(first.version()).isEqualTo(1);
                assertThat(first.override()).isEqualTo("10");
                Future<RuntimeConfigService.Setting> waiting = executor.submit(() ->
                        f.tx.execute(other -> f.b.write(f.otherActor, f.key, "20", 0, REASON)));
                awaitWaiting();
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            assertConflict(competing);
            assertThat(f.a.read(f.key).version()).isEqualTo(1);
            assertThat(f.a.read(f.key).effectiveValue()).isEqualTo("10");
            assertThat(f.history()).containsExactly(1);
            verify(f.audit).record(argThat(entry -> entry.actor().userId().equals(f.actor.userId())
                    && entry.after().get("version").equals(1) && entry.after().get("value").equals("10")));
            verifyNoMoreInteractions(f.audit);
            // A stale pod may submit the same canonical value using the correct actual version:
            // return the locked DB state, rather than its own stale snapshot, and do not append history.
            var noop = f.tx.execute(status -> f.b.write(f.otherActor, f.key, "010", 1, REASON));
            assertThat(noop.version()).isEqualTo(1);
            assertThat(noop.override()).isEqualTo("10");
            assertThat(noop.updatedBy()).isEqualTo(f.actor.userId());
            assertThat(f.history()).containsExactly(1);
            verifyNoMoreInteractions(f.audit);
        }
    }

    @Test
    void revertTombstoneSurvivesFreshReadAndRestartAndVersionAdvances() {
        try (var f = new Fixture()) {
            f.tx.execute(status -> f.a.write(f.actor, f.key, "10", 0, REASON));
            var reverted = f.tx.execute(status -> f.a.write(f.actor, f.key, null, 1, REASON));
            assertThat(reverted.version()).isEqualTo(2);
            assertThat(reverted.override()).isNull();
            assertThat(reverted.effectiveValue()).isEqualTo("5");
            assertThat(f.a.read(f.key)).usingRecursiveComparison().isEqualTo(reverted);
            assertThat(f.a.list()).anyMatch(value -> value.key().equals(f.key)
                    && value.version() == 2 && value.override() == null);
            var restarted = f.service();
            assertThat(restarted.read(f.key)).usingRecursiveComparison().isEqualTo(reverted);
            assertThat(restarted.override(f.key)).isEmpty();
            var noop = f.tx.execute(status -> f.b.write(f.otherActor, f.key, null, 2, REASON));
            assertThat(noop).usingRecursiveComparison().isEqualTo(reverted);
            assertThat(f.history()).containsExactly(1, 2);
            assertThatThrownBy(() -> f.tx.execute(status -> restarted.write(f.otherActor, f.key, "20", 0, REASON)))
                    .isInstanceOfSatisfying(NexoraException.class, error -> assertThat(error.code()).isEqualTo(ErrorCode.CONFLICT));
            var next = f.tx.execute(status -> restarted.write(f.otherActor, f.key, "20", 2, REASON));
            assertThat(next.version()).isEqualTo(3);
            assertThat(next.effectiveValue()).isEqualTo("20");
            assertThat(f.history()).containsExactly(1, 2, 3);
            verify(f.audit, times(3)).record(org.mockito.ArgumentMatchers.any());
        }
    }

    @Test
    void revertAndAnotherEditCannotBothUseTheSameVersionAndOtherKeysRemainIndependent() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newFixedThreadPool(2)) {
            f.tx.execute(status -> f.a.write(f.actor, f.key, "10", 0, REASON));
            Future<RuntimeConfigService.Setting> competing = f.tx.execute(status -> {
                assertThat(f.a.write(f.actor, f.key, null, 1, REASON).version()).isEqualTo(2);
                var waiting = executor.submit(() -> f.tx.execute(other ->
                        f.b.write(f.otherActor, f.key, "20", 1, REASON)));
                awaitWaiting();
                var independent = executor.submit(() -> f.tx.execute(other ->
                        f.b.write(f.otherActor, f.otherKey, "20", 0, REASON)));
                try {
                    assertThat(independent.get(10, TimeUnit.SECONDS).version()).isEqualTo(1);
                } catch (Exception e) {
                    throw new AssertionError(e);
                }
                return waiting;
            });
            assertConflict(competing);
            assertThat(f.a.read(f.key).version()).isEqualTo(2);
            assertThat(f.a.read(f.key).override()).isNull();
            assertThat(f.history()).containsExactly(1, 2);
            assertThat(f.a.read(f.otherKey).effectiveValue()).isEqualTo("20");
            verify(f.audit, times(3)).record(org.mockito.ArgumentMatchers.any());
        }
    }

    @Test
    void invalidBoundsAndRateLimitPermissionNeverWrite() {
        try (var f = new Fixture()) {
            assertThatThrownBy(() -> f.tx.execute(status -> f.a.write(f.actor, f.key, "999", 0, REASON)))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> f.tx.execute(status -> f.a.write(f.actor, f.rateKey, "10", 0, REASON)))
                    .isInstanceOfSatisfying(NexoraException.class, error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThat(f.history()).isEmpty();
            assertThat(f.a.read(f.rateKey).version()).isZero();
            verifyNoMoreInteractions(f.audit);
        }
    }

    private static void assertConflict(Future<?> waiting) {
        assertThatThrownBy(() -> waiting.get(10, TimeUnit.SECONDS))
                .isInstanceOf(ExecutionException.class)
                .hasCauseInstanceOf(NexoraException.class)
                .satisfies(error -> assertThat(((NexoraException) error.getCause()).code()).isEqualTo(ErrorCode.CONFLICT));
    }

    private static void awaitWaiting() {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                      AND wait_event_type='Lock' AND wait_event='advisory'
                      AND query LIKE '%pg_advisory_xact_lock%'
                    """, Long.class);
            if (count != null && count > 0) return;
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError(e);
            }
        }
        throw new AssertionError("Competing CAS request never waited for the runtime setting lock");
    }

    private static NexoraPrincipal actor() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(Role.ADMIN),
                Set.of(Permission.CONFIG_WRITE), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd", "webauthn"), NOW, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        private final String key = "synthetic.test." + UUID.randomUUID();
        private final String otherKey = "synthetic.test." + UUID.randomUUID();
        private final String rateKey = "synthetic.rate." + UUID.randomUUID();
        private final NexoraPrincipal actor = actor(), otherActor = actor();
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final TransactionTemplate tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        private final RuntimeConfigStore store = new RuntimeConfigStore(ThrowawayPostgres.jdbc());
        private final RuntimeConfigService a = service(), b = service();

        RuntimeConfigService service() {
            var redis = mock(StringRedisTemplate.class);
            @SuppressWarnings("unchecked")
            ValueOperations<String, String> values = mock(ValueOperations.class);
            when(redis.opsForValue()).thenReturn(values);
            var contributor = (RuntimeSettingContributor) () -> List.of(
                    RuntimeSettingDefinition.integer(key, 1, 100, 5, "Synthetic fixture"),
                    RuntimeSettingDefinition.integer(otherKey, 1, 100, 5, "Synthetic second fixture"),
                    RuntimeSettingDefinition.rateLimit(rateKey, 1, 100, 5, "Synthetic rate fixture"));
            var service = new RuntimeConfigService(store, redis, audit, mock(SignedCursor.class), CLOCK,
                    List.of(contributor), Duration.ofSeconds(60));
            service.initialLoad();
            return service;
        }

        List<Integer> history() {
            return ThrowawayPostgres.jdbc().queryForList("""
                    SELECT version FROM featureflags_config_history WHERE key=? ORDER BY version
                    """, Integer.class, key);
        }

        @Override
        public void close() {
            // Append-only history is left untouched in this disposable DB. Test keys are unique
            // and cannot be read by any product catalogue; clear only the synthetic overrides.
            ThrowawayPostgres.jdbc().update("DELETE FROM featureflags_config WHERE key IN (?, ?, ?)",
                    key, otherKey, rateKey);
        }
    }
}
