package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import com.nexora.users.api.AccountSecurity;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

/** Only disposable identity and ledger rows; no export generation or storage calls. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ExportRequestReceiptDbTest {

    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00.123456Z");

    @Test
    void simultaneousFirstOwnerRequestsReturnOneExactReceipt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var created = new CountDownLatch(1);
            var started = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> f.tx.execute(status -> {
                var receipt = f.service.requestExport(f.actor);
                created.countDown();
                try {
                    if (!release.await(20, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("fixture timeout");
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(e);
                }
                return receipt;
            }));
            try {
                assertThat(created.await(20, TimeUnit.SECONDS)).isTrue();
                var second = pool.submit(() -> {
                    started.countDown();
                    return f.request();
                });
                assertThat(started.await(20, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> second.get(200, TimeUnit.MILLISECONDS))
                        .isInstanceOf(TimeoutException.class);
                release.countDown();
                var original = first.get(30, TimeUnit.SECONDS);
                var repeat = second.get(30, TimeUnit.SECONDS);
                assertThat(original.created()).isTrue();
                assertThat(original.status()).isEqualTo("VERIFIED");
                assertThat(repeat).isEqualTo(new AccountLifecycleService.ExportScheduled(
                        original.requestId(), "VERIFIED", false));
                assertThat(f.rows()).isOne();
                verify(f.rateLimiter).consumeOrThrow(RateLimitPolicy.DATA_EXPORT, RateLimiter.userKey(f.owner));
                verifyNoMoreInteractions(f.rateLimiter);
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void newerTerminalHistoryCannotShadowOlderOpenWorkAndRightsRemainAvailable() {
        try (var f = new Fixture()) {
            UUID open = UUID.randomUUID();
            UUID completed = UUID.randomUUID();
            f.tx.executeWithoutResult(status -> {
                var queued = DataRequestEntity.export(open, f.owner, NOW.minusSeconds(3600));
                queued.markInProgress(NOW.minusSeconds(1800));
                f.requests.save(queued);
                var done = DataRequestEntity.export(completed, f.owner, NOW.minusSeconds(1800));
                done.markCompleted(NOW.minusSeconds(300), false);
                f.requests.save(done);
            });
            for (String state : Set.of("ACTIVE", "SUSPENDED", "DELETION_PENDING")) {
                f.state(state);
                assertThat(f.request()).isEqualTo(new AccountLifecycleService.ExportScheduled(
                        open, "IN_PROGRESS", false));
            }
            assertThat(f.rows()).isEqualTo(2);
            verifyNoInteractions(f.rateLimiter);
            f.state("DEACTIVATED");
            assertThatThrownBy(f::request).isInstanceOfSatisfying(NexoraException.class,
                    error -> assertThat(error.code()).isEqualTo(ErrorCode.ACCOUNT_RESTRICTED));
            f.state("DELETED");
            assertThatThrownBy(f::request).isInstanceOfSatisfying(NexoraException.class,
                    error -> assertThat(error.code()).isEqualTo(ErrorCode.SESSION_REVOKED));
            assertThat(f.rows()).isEqualTo(2);
            verifyNoInteractions(f.rateLimiter);
            f.state("ACTIVE");
            f.tx.executeWithoutResult(status ->
                    f.requests.findByIdForUpdate(open).orElseThrow().markCompleted(NOW, false));
            var next = f.request();
            assertThat(next.created()).isTrue();
            assertThat(next.requestId()).isNotIn(open, completed);
            assertThat(next.status()).isEqualTo("VERIFIED");
            assertThat(f.rows()).isEqualTo(3);
            verify(f.rateLimiter).consumeOrThrow(RateLimitPolicy.DATA_EXPORT, RateLimiter.userKey(f.owner));
            verifyNoMoreInteractions(f.rateLimiter);
        }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final NexoraPrincipal actor = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        final JdbcTemplate jdbc;
        final TransactionTemplate tx;
        final EntityManagerFactory emf;
        final DataRequestRepository requests;
        final RateLimiter rateLimiter = mock(RateLimiter.class);
        final AccountLifecycleService service;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(DataRequestEntity.class)
                    .addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            requests = factory.getRepository(DataRequestRepository.class);
            var users = factory.getRepository(UserRepository.class);
            var accounts = mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(call ->
                    users.lockStateForSecurityChange(call.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            service = new AccountLifecycleService(requests, accounts, mock(AccountSecurity.class),
                    new InMemoryObjectStorage(), PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC),
                    rateLimiter, mock(ExportPartStore.class), mock(DomainEventPublisher.class));
            String handle = "exp" + owner.toString().replace("-", "").substring(0, 16);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                    """, owner, handle, handle, "Fixture");
        }

        AccountLifecycleService.ExportScheduled request() {
            return tx.execute(status -> service.requestExport(actor));
        }

        int rows() {
            return jdbc.queryForObject("SELECT count(*) FROM privacy_data_request WHERE user_id=?",
                    Integer.class, owner);
        }

        void state(String state) {
            jdbc.update("UPDATE identity_user SET state=? WHERE id=?", state, owner);
        }

        @Override
        public void close() {
            jdbc.update("DELETE FROM privacy_data_request WHERE user_id=?", owner);
            jdbc.update("DELETE FROM identity_user WHERE id=?", owner);
            emf.close();
        }
    }
}
