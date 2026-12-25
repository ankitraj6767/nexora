package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.infrastructure.*;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Actual disposable owner locks, keyword uniqueness, active count and replacement. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MutedKeywordWriteDbTest {
    private static final Instant NOW = Instant.parse("2026-12-01T10:00:00.123456789Z");
    private static final Instant STORED_NOW = Instant.parse("2026-12-01T10:00:00.123456Z");

    @Test
    void ownerCapSerializesConcurrentDistinctChoicesAndAllowsReplacement() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            for (int i = 0; i < 99; i++) {
                f.seed("synthetic" + i, null);
            }
            var wrote = new CountDownLatch(1);
            var started = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first = pool.submit(() -> f.tx.execute(status -> {
                var receipt = f.writes.muteKeyword(f.actor, "Fixture A", MuteEntity.Scope.FEED, Duration.ofDays(1));
                wrote.countDown();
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
                assertThat(wrote.await(20, TimeUnit.SECONDS)).isTrue();
                var second = pool.submit(() -> {
                    started.countDown();
                    return f.mute("Fixture B", MuteEntity.Scope.ALL, null);
                });
                assertThat(started.await(20, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> second.get(200, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var receipt = first.get(30, TimeUnit.SECONDS);
                assertThat(receipt).isEqualTo(new RelationshipWriteService.MutedKeyword(
                        "fixture a", MuteEntity.Scope.FEED, STORED_NOW.plus(Duration.ofDays(1)), STORED_NOW));
                assertThatThrownBy(() -> second.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class, e -> assertCap(e.getCause()));
                assertThat(f.list()).contains(receipt).hasSize(100);
                var replacement = f.mute(" #Fíxture A ", MuteEntity.Scope.NOTIFICATIONS, null);
                assertThat(replacement).isEqualTo(new RelationshipWriteService.MutedKeyword(
                        "fixture a", MuteEntity.Scope.NOTIFICATIONS, null, STORED_NOW));
                assertThat(f.list()).contains(replacement).doesNotContain(receipt).hasSize(100);
                assertThat(f.keywordRows()).isEqualTo(100);
                f.unmute("FIXTURE A");
                assertThat(f.list()).hasSize(99);
                assertThat(f.mute("Fixture B", null, null).scope()).isEqualTo(MuteEntity.Scope.ALL);
                assertThat(f.list()).hasSize(100);
                verifyNoInteractions(f.events);
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void expiryAndOwnerVisibilityRemainExact() {
        try (var f = new Fixture()) {
            f.seed("expired fixture", STORED_NOW.minusSeconds(1));
            f.jdbc.update("""
                    INSERT INTO socialgraph_mute(id,muter_id,muted_id,scope,created_at)
                    VALUES (?,?,?,'ALL',?)
                    """, UUID.randomUUID(), f.owner, UUID.randomUUID(), java.sql.Timestamp.from(STORED_NOW));
            UUID other = UUID.randomUUID();
            f.jdbc.update("""
                    INSERT INTO socialgraph_mute(id,muter_id,keyword,scope,created_at)
                    VALUES (?,?, 'other fixture','ALL',?)
                    """, UUID.randomUUID(), other, java.sql.Timestamp.from(STORED_NOW));
            try {
                assertThat(f.list()).isEmpty();
                var replaced = f.mute("EXPIRED FIXTURE", null, null);
                assertThat(f.list()).containsExactly(replaced);
                assertThat(f.keywordRows()).isOne();
                f.unmute("other fixture");
                assertThat(f.jdbc.queryForObject("SELECT count(*) FROM socialgraph_mute WHERE muter_id=?",
                        Integer.class, other)).isOne();
                f.jdbc.update("UPDATE identity_user SET state='SUSPENDED' WHERE id=?", f.owner);
                assertThatThrownBy(() -> f.mute("new fixture", null, null))
                        .isInstanceOfSatisfying(NexoraException.class,
                                e -> assertThat(e.code()).isEqualTo(ErrorCode.ACCOUNT_RESTRICTED));
                assertThatThrownBy(() -> f.unmute("expired fixture"))
                        .isInstanceOfSatisfying(NexoraException.class,
                                e -> assertThat(e.code()).isEqualTo(ErrorCode.ACCOUNT_RESTRICTED));
                assertThat(f.list()).containsExactly(replaced);
                verifyNoInteractions(f.events);
            } finally {
                f.jdbc.update("DELETE FROM socialgraph_mute WHERE muter_id=?", other);
            }
        }
    }

    private static void assertCap(Throwable failure) {
        assertThat(failure).isInstanceOfSatisfying(NexoraException.class, e -> {
            assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
            assertThat(e.details()).singleElement().satisfies(d -> assertThat(d.code()).isEqualTo("TOO_MANY"));
        });
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final NexoraPrincipal actor = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        final JdbcTemplate jdbc;
        final TransactionTemplate tx;
        final EntityManagerFactory emf;
        final DomainEventPublisher events = mock(DomainEventPublisher.class);
        final RelationshipWriteService writes;

        @SuppressWarnings("unchecked")
        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(MuteEntity.class)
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
            var mutes = factory.getRepository(MuteRepository.class);
            var users = factory.getRepository(UserRepository.class);
            var accounts = mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(call ->
                    users.lockStateForSecurityChange(call.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            writes = new RelationshipWriteService(mock(FollowRepository.class), mock(FriendshipRepository.class),
                    mock(BlockRepository.class), mock(CloseFriendRepository.class), mutes, mock(RestrictRepository.class),
                    accounts, mock(PrivacyDecisionService.class), mock(RateLimiter.class), events,
                    PropertiesFixture.defaults(), Clock.fixed(NOW, ZoneOffset.UTC), mock(ObjectProvider.class),
                    mock(FollowerDailyStore.class), mock(GraphCounterStore.class));
            String handle = "mute" + owner.toString().replace("-", "").substring(0, 16);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                    """, owner, handle, handle, "Fixture");
        }

        void seed(String keyword, Instant expiresAt) {
            jdbc.update("""
                    INSERT INTO socialgraph_mute(id,muter_id,keyword,scope,created_at,expires_at)
                    VALUES (?,?,?,'ALL',?,?)
                    """, UUID.randomUUID(), owner, keyword, java.sql.Timestamp.from(STORED_NOW),
                    expiresAt == null ? null : java.sql.Timestamp.from(expiresAt));
        }

        RelationshipWriteService.MutedKeyword mute(String keyword, MuteEntity.Scope scope, Duration duration) {
            return tx.execute(status -> writes.muteKeyword(actor, keyword, scope, duration));
        }

        void unmute(String keyword) {
            tx.executeWithoutResult(status -> writes.unmuteKeyword(actor, keyword));
        }

        java.util.List<RelationshipWriteService.MutedKeyword> list() {
            return tx.execute(status -> writes.mutedKeywords(actor));
        }

        int keywordRows() {
            return jdbc.queryForObject("SELECT count(*) FROM socialgraph_mute WHERE muter_id=? AND keyword IS NOT NULL",
                    Integer.class, owner);
        }

        @Override
        public void close() {
            jdbc.update("DELETE FROM socialgraph_mute WHERE muter_id=?", owner);
            jdbc.update("DELETE FROM identity_user WHERE id=?", owner);
            emf.close();
        }
    }
}
