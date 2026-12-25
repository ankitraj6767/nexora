package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.AttemptLedger;
import com.nexora.auth.domain.OtpChallengeEntity;
import com.nexora.auth.domain.OtpService;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.SessionRevocationCheck;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.interceptor.TransactionProxyFactoryBean;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

/** Synthetic challenge receipts on disposable PostgreSQL, with the real independent ledger transactions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class OtpAttemptBudgetDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T12:00:00Z");
    private static final OtpChallengeEntity.Purpose PURPOSE = OtpChallengeEntity.Purpose.ACCOUNT_RECOVERY;
    private static final String NOT_ISSUED = "not-issued-fixture-code";

    @Test void attemptBudgetSurvivesRejectedOuterTransactionsAndFinalAllowedAttemptCanSucceed() {
        try (var f = new Fixture()) {
            var first = f.issue();
            for (int i = 1; i <= 5; i++) {
                invalid(() -> f.verify(NOT_ISSUED));
                assertThat(f.load(first.challengeId()).getAttempts()).isEqualTo((short) i);
            }
            assertThat(f.hasOpen()).isFalse();
            invalid(() -> f.verify(first.code()));
            assertThat(f.load(first.challengeId()).getAttempts()).isEqualTo((short) 5);
            assertThat(f.load(first.challengeId()).getConsumedAt()).isNull();

            // A new challenge has its own budget. An ordinary successful last permitted entry is accepted.
            var newest = f.issue();
            for (int i = 0; i < 4; i++) invalid(() -> f.verify(NOT_ISSUED));
            assertThat(f.verify(newest.code()).getId()).isEqualTo(newest.challengeId());
            var redeemed = f.load(newest.challengeId());
            assertThat(redeemed.getAttempts()).isEqualTo((short) 5);
            assertThat(redeemed.getConsumedAt()).isEqualTo(NOW);
            assertThat(f.hasOpen()).isFalse();
            invalid(() -> f.verify(newest.code()));
            assertThat(f.load(newest.challengeId()).getAttempts()).isEqualTo((short) 5);
        }
    }

    @Test void concurrentRejectedEntriesCannotChargeBeyondTheLastAllowedAttempt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var issued = f.issue();
            for (int i = 0; i < 4; i++) invalid(() -> f.verify(NOT_ISSUED));
            var start = new CountDownLatch(1);
            var first = pool.submit(() -> verifyAfter(start, f, NOT_ISSUED));
            var second = pool.submit(() -> verifyAfter(start, f, NOT_ISSUED));
            start.countDown();
            assertThat(first.get(10, TimeUnit.SECONDS)).isFalse();
            assertThat(second.get(10, TimeUnit.SECONDS)).isFalse();
            assertThat(f.load(issued.challengeId()).getAttempts()).isEqualTo((short) 5);
            assertThat(f.hasOpen()).isFalse();
        }
    }

    @Test void twoConcurrentConfirmationsCanCommitOnlyOneReceipt() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var issued = f.issue();
            var start = new CountDownLatch(1);
            var first = pool.submit(() -> verifyAfter(start, f, issued.code()));
            var second = pool.submit(() -> verifyAfter(start, f, issued.code()));
            start.countDown();
            var outcomes = List.of(first.get(10, TimeUnit.SECONDS), second.get(10, TimeUnit.SECONDS));
            assertThat(outcomes).containsExactlyInAnyOrder(true, false);
            assertThat(f.load(issued.challengeId()).getConsumedAt()).isNotNull();
            assertThat(f.load(issued.challengeId()).getAttempts()).isBetween((short) 1, (short) 2);
        }
    }

    @Test void newestExhaustedOrConsumedChallengeNeverFallsBackToEarlierOpenRow() {
        try (var f = new Fixture()) {
            var newest = f.issue();
            var row = f.load(newest.challengeId());
            // A synthetic overlapping-insert shape: the older row remains open in storage.
            // It must never be selected merely because the newest row is no longer usable.
            UUID earlier = UUID.randomUUID();
            f.tx.executeWithoutResult(s -> f.em.persist(new OtpChallengeEntity(earlier, f.owner, PURPOSE,
                    OtpChallengeEntity.Channel.SMS, row.getDestinationHash(), Hashing.sha256(NOT_ISSUED),
                    (short) 5, NOW.minusSeconds(1), NOW.plusSeconds(60))));
            for (int i = 0; i < 5; i++) invalid(() -> f.verify("different-synthetic-entry"));
            assertThat(f.hasOpen()).isFalse();
            invalid(() -> f.verify(NOT_ISSUED));
            assertThat(f.load(earlier).getAttempts()).isZero();
            assertThat(f.load(earlier).isOpen(NOW)).isTrue();
        }
    }

    @Test void successfulConsumptionSurvivesRollbackOfAnOuterAction() {
        try (var f = new Fixture()) {
            var issued = f.issue();
            assertThatThrownBy(() -> f.tx.executeWithoutResult(s -> {
                f.otp.verify(PURPOSE, f.destination, issued.code());
                throw new IllegalStateException("synthetic downstream rollback");
            })).isInstanceOf(IllegalStateException.class);
            assertThat(f.load(issued.challengeId()).getConsumedAt()).isEqualTo(NOW);
            invalid(() -> f.verify(issued.code()));
        }
    }

    private static boolean verifyAfter(CountDownLatch gate, Fixture f, String code) throws InterruptedException {
        if (!gate.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("fixture gate timeout");
        try {
            f.verify(code);
            return true;
        } catch (NexoraException rejected) {
            assertThat(rejected.code()).isEqualTo(ErrorCode.OTP_INVALID);
            return false;
        }
    }

    private static void invalid(org.assertj.core.api.ThrowableAssert.ThrowingCallable action) {
        assertThatThrownBy(action).isInstanceOfSatisfying(NexoraException.class,
                ex -> assertThat(ex.code()).isEqualTo(ErrorCode.OTP_INVALID));
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final String destination = "synthetic-" + owner + "@example.invalid";
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final OtpChallengeRepository repo;
        final OtpService otp;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            var cfg = new Configuration().addAnnotatedClass(OtpChallengeEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            repo = new JpaRepositoryFactory(em).getRepository(OtpChallengeRepository.class);
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            var target = new AttemptLedger(repo, mock(MfaChallengeRepository.class), mock(RefreshTokenRepository.class),
                    mock(SessionRepository.class), mock(SessionRevocationCheck.class), clock);
            var proxy = new TransactionProxyFactoryBean();
            proxy.setTransactionManager(manager);
            proxy.setTarget(target);
            proxy.setProxyTargetClass(true);
            var attributes = new Properties();
            attributes.setProperty("chargeOtpAttempt", "PROPAGATION_REQUIRES_NEW");
            attributes.setProperty("consumeOtpChallenge", "PROPAGATION_REQUIRES_NEW");
            proxy.setTransactionAttributes(attributes);
            proxy.afterPropertiesSet();
            otp = new OtpService(repo, (AttemptLedger) proxy.getObject(), clock, PropertiesFixture.defaults());
        }

        OtpService.IssuedCode issue() {
            return tx.execute(s -> otp.issue(owner, PURPOSE, OtpChallengeEntity.Channel.SMS, destination,
                    OtpService.DEFAULT_TTL));
        }

        OtpChallengeEntity verify(String code) {
            return tx.execute(s -> otp.verify(PURPOSE, destination, code));
        }

        boolean hasOpen() {
            return tx.execute(s -> otp.hasOpenChallenge(PURPOSE, destination));
        }

        OtpChallengeEntity load(UUID id) {
            return tx.execute(s -> repo.findById(id).orElseThrow());
        }

        @Override public void close() {
            try { emf.close(); }
            finally { ThrowawayPostgres.jdbc().update("DELETE FROM auth_otp_challenge WHERE user_id=?", owner); }
        }
    }
}
