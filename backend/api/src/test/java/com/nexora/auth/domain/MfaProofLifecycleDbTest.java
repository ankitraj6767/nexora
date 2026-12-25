package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.crypto.SecretBox;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.SessionRevocationCheck;
import com.nexora.security.api.LoginEventRecorder;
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
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Properties;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** MFA receipts on a disposable PostgreSQL instance; synthetic seed/codes, no real sign-ins or providers. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class MfaProofLifecycleDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T12:00:05Z");
    private static final ClientContext CLIENT = new ClientContext("web", "fixture", "synthetic-device", null, null, null);

    @Test void finalTicketAttemptCannotBeExceededAndSuccessClaimIsSingleUse() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var ticket = f.ticket(NOW);
            for (int i = 1; i <= 4; i++) assertThat(f.ledger.chargeMfaAttempt(ticket.id())).isEqualTo(i);
            CountDownLatch go = new CountDownLatch(1);
            var first = pool.submit(after(go, () -> allowed(() -> f.ledger.chargeMfaAttempt(ticket.id()), ErrorCode.SESSION_REVOKED)));
            var second = pool.submit(after(go, () -> allowed(() -> f.ledger.chargeMfaAttempt(ticket.id()), ErrorCode.SESSION_REVOKED)));
            go.countDown();
            assertThat(List.of(first.get(10, TimeUnit.SECONDS), second.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(f.ticketRow(ticket.id()).getAttempts()).isEqualTo(5);
            f.ledger.consumeMfaChallenge(ticket.id());
            assertCode(ErrorCode.SESSION_REVOKED, () -> f.ledger.consumeMfaChallenge(ticket.id()));
            assertThat(f.ticketRow(ticket.id()).getConsumedAt()).isEqualTo(NOW);
        }
    }

    @Test void overlappingDifferentValidFactorsCannotOpenTwoSessionsFromOneTicket() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var ticket = f.ticket(NOW);
            var firstCode = f.recovery();
            var secondCode = f.recovery();
            var go = new CountDownLatch(1);
            var a = pool.submit(after(go, () -> allowed(() -> f.complete(ticket.token(), firstCode.code()), ErrorCode.SESSION_REVOKED)));
            var b = pool.submit(after(go, () -> allowed(() -> f.complete(ticket.token(), secondCode.code()), ErrorCode.SESSION_REVOKED)));
            go.countDown();
            assertThat(List.of(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            verify(f.login, times(1)).completeLogin(any(), anySet(), eq(CLIENT));
            assertThat(f.tx.<Long>execute(s -> f.recoveryCodes.countUnused(f.owner))).isOne();
            assertThat(f.ticketRow(ticket.id()).getConsumedAt()).isNotNull();
        }
    }

    @Test void actualMatchedDriftStepCannotBeAcceptedAgainInTheNextWindowButRecoveryStillWorks() {
        try (var f = new Fixture()) {
            f.seedConfirmedTotp();
            long currentStep = NOW.getEpochSecond() / 30;
            String candidate = Totp.generate(f.seed, currentStep + 1, 6);
            // All values in this test are synthetic and never delivered to any account.
            assertThat(Totp.verify(f.seed, candidate, NOW)).isEqualTo(currentStep + 1);
            f.stepUp(candidate);
            Instant accepted = Instant.ofEpochSecond((currentStep + 1) * 30);
            assertThat(f.totpRow().getLastUsedAt()).isEqualTo(accepted);
            f.clock.now = accepted.plusSeconds(2);
            assertCode(ErrorCode.OTP_INVALID, () -> f.stepUp(candidate));
            var recovery = f.recovery();
            f.stepUp(recovery.code());
            assertThat(f.recoveryRow(recovery.id()).getUsedAt()).isNotNull();
            assertThat(f.totpRow().getLastUsedAt()).isEqualTo(accepted);
        }
    }

    @Test void twoSimultaneousSessionsCannotBothAssertTheSameTotpStep() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.seedConfirmedTotp();
            long step = NOW.getEpochSecond() / 30;
            String candidate = Totp.generate(f.seed, step, 6);
            var go = new CountDownLatch(1);
            var a = pool.submit(after(go, () -> allowed(() -> f.stepUp(candidate), ErrorCode.OTP_INVALID)));
            var b = pool.submit(after(go, () -> allowed(() -> f.stepUp(candidate), ErrorCode.OTP_INVALID)));
            go.countDown();
            assertThat(List.of(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(f.totpRow().getLastUsedAt()).isEqualTo(Instant.ofEpochSecond(step * 30));
        }
    }

    @Test void recoveryCodeIsSingleUseAcrossConcurrentStepUps() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var code = f.recovery();
            var go = new CountDownLatch(1);
            var a = pool.submit(after(go, () -> allowed(() -> f.stepUp(code.code()), ErrorCode.OTP_INVALID)));
            var b = pool.submit(after(go, () -> allowed(() -> f.stepUp(code.code()), ErrorCode.OTP_INVALID)));
            go.countDown();
            assertThat(List.of(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(f.recoveryRow(code.id()).getUsedAt()).isEqualTo(NOW);
        }
    }

    @Test void overlappingEnrollmentConfirmationsIssueOnlyOneRecoverySet() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.seedUnconfirmedTotp();
            long step = NOW.getEpochSecond() / 30;
            String candidate = Totp.generate(f.seed, step, 6);
            var go = new CountDownLatch(1);
            Callable<Boolean> confirm = () -> allowed(() -> {
                List<String> codes = f.tx.execute(s -> f.service.confirmTotpEnrolment(f.principal(), candidate));
                assertThat(codes).hasSize(10);
            }, ErrorCode.CONFLICT);
            var a = pool.submit(after(go, confirm));
            var b = pool.submit(after(go, confirm));
            go.countDown();
            assertThat(List.of(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(f.tx.<Long>execute(s -> f.recoveryCodes.countUnused(f.owner))).isEqualTo(10L);
            assertThat(f.totpRow().getLastUsedAt()).isEqualTo(Instant.ofEpochSecond(step * 30));
        }
    }

    @Test void supersededOrExpiredTicketsCannotChargeOrClaimAndMismatchBurnRemainsIdempotent() {
        try (var f = new Fixture()) {
            var older = f.ticket(NOW.minusSeconds(5));
            f.ledger.chargeMfaAttempt(older.id());
            var newer = f.ticket(NOW); // synthetic overlapping issuance, both rows initially open
            assertCode(ErrorCode.SESSION_REVOKED, () -> f.ledger.chargeMfaAttempt(older.id()));
            assertCode(ErrorCode.SESSION_REVOKED, () -> f.ledger.consumeMfaChallenge(older.id()));
            f.ledger.burnMfaChallenge(newer.id());
            f.ledger.burnMfaChallenge(newer.id());
            assertCode(ErrorCode.SESSION_REVOKED, () -> f.ledger.chargeMfaAttempt(newer.id()));
            var expiring = f.ticket(NOW.plusSeconds(1));
            f.clock.now = NOW.plusSeconds(200);
            assertCode(ErrorCode.SESSION_REVOKED, () -> f.ledger.chargeMfaAttempt(expiring.id()));
        }
    }

    private static <T> Callable<T> after(CountDownLatch gate, Callable<T> task) {
        return () -> { if (!gate.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("fixture timeout"); return task.call(); };
    }

    private static boolean allowed(org.assertj.core.api.ThrowableAssert.ThrowingCallable action, ErrorCode rejected) throws Exception {
        try { action.call(); return true; }
        catch (NexoraException ex) { assertThat(ex.code()).isEqualTo(rejected); return false; }
        catch (Exception ex) { throw ex; }
        catch (Throwable fatal) { throw new AssertionError(fatal); }
    }

    private static void assertCode(ErrorCode code, org.assertj.core.api.ThrowableAssert.ThrowingCallable action) {
        assertThatThrownBy(action).isInstanceOfSatisfying(NexoraException.class,
                ex -> assertThat(ex.code()).isEqualTo(code));
    }

    private record Ticket(UUID id, String token) {
        @Override public String toString() { return "Synthetic ticket receipt"; }
    }
    private record Recovery(UUID id, String code) {
        @Override public String toString() { return "Synthetic recovery receipt"; }
    }

    private static final class MutableClock extends Clock {
        volatile Instant now = NOW;
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return Clock.fixed(now, zone); }
        @Override public Instant instant() { return now; }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final byte[] seed = new byte[20];
        final byte[] encrypted = new byte[] { 9, 8, 7 }; // synthetic ciphertext; only mock SecretBox sees it
        final MutableClock clock = new MutableClock();
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final MfaChallengeRepository tickets;
        final TotpRepository totp;
        final RecoveryCodeRepository recoveryCodes;
        final AttemptLedger ledger;
        final MfaService service;
        final LoginService login = mock(LoginService.class);

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            var cfg = new Configuration().addAnnotatedClass(MfaChallengeEntity.class)
                    .addAnnotatedClass(TotpEntity.class).addAnnotatedClass(RecoveryCodeEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            tickets = factory.getRepository(MfaChallengeRepository.class);
            totp = factory.getRepository(TotpRepository.class);
            recoveryCodes = factory.getRepository(RecoveryCodeRepository.class);
            var sessions = mock(SessionRepository.class);
            when(sessions.recordStepUpIfLive(any(), eq(owner), eq("otp"), any())).thenReturn(1);
            var raw = new AttemptLedger(mock(OtpChallengeRepository.class), tickets, mock(RefreshTokenRepository.class),
                    sessions, mock(SessionRevocationCheck.class), clock);
            var proxy = new TransactionProxyFactoryBean();
            proxy.setTransactionManager(manager); proxy.setTarget(raw); proxy.setProxyTargetClass(true);
            var attributes = new Properties();
            attributes.setProperty("chargeMfaAttempt", "PROPAGATION_REQUIRES_NEW");
            attributes.setProperty("consumeMfaChallenge", "PROPAGATION_REQUIRES_NEW");
            attributes.setProperty("burnMfaChallenge", "PROPAGATION_REQUIRES_NEW");
            proxy.setTransactionAttributes(attributes); proxy.afterPropertiesSet();
            ledger = (AttemptLedger) proxy.getObject();
            var accounts = mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(owner)).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
            var account = new AccountDirectory.Account(owner, "fixture", "Fixture", NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW", null, false, false);
            when(login.accountById(owner)).thenReturn(Optional.of(account));
            when(login.completeLogin(any(), anySet(), any())).thenReturn(new LoginOutcome.Authenticated(null, false, false));
            var box = mock(SecretBox.class);
            when(box.decrypt(any(byte[].class))).thenReturn(seed);
            service = new MfaService(totp, recoveryCodes, tickets, ledger, sessions, accounts, login, box,
                    mock(RateLimiter.class), mock(LoginEventRecorder.class), mock(DomainEventPublisher.class),
                    clock, PropertiesFixture.defaults());
        }

        Ticket ticket(Instant created) {
            UUID id = UUID.randomUUID();
            String token = "synthetic-ticket-" + UUID.randomUUID();
            tx.executeWithoutResult(s -> em.persist(new MfaChallengeEntity(id, owner, Hashing.sha256(token),
                    CLIENT, created, created.plusSeconds(60))));
            return new Ticket(id, token);
        }

        Recovery recovery() {
            UUID id = UUID.randomUUID();
            String code = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            tx.executeWithoutResult(s -> em.persist(new RecoveryCodeEntity(id, owner,
                    Hashing.sha256(Hashing.normaliseRecoveryCode(code)), NOW)));
            return new Recovery(id, code);
        }

        void seedUnconfirmedTotp() {
            tx.executeWithoutResult(s -> em.persist(new TotpEntity(owner, encrypted, NOW.minusSeconds(120))));
        }
        void seedConfirmedTotp() {
            seedUnconfirmedTotp();
            assertThat(tx.<Integer>execute(s -> totp.claimConfirmation(owner, encrypted,
                    NOW.minusSeconds(60), NOW.minusSeconds(60)))).isOne();
        }
        void complete(String ticket, String code) { tx.executeWithoutResult(s -> service.completeLogin(ticket, code, CLIENT)); }
        void stepUp(String code) { tx.executeWithoutResult(s -> service.stepUp(principal(), code)); }
        TotpEntity totpRow() { return tx.execute(s -> totp.findById(owner).orElseThrow()); }
        MfaChallengeEntity ticketRow(UUID id) { return tx.execute(s -> tickets.findById(id).orElseThrow()); }
        RecoveryCodeEntity recoveryRow(UUID id) { return tx.execute(s -> recoveryCodes.findById(id).orElseThrow()); }
        NexoraPrincipal principal() {
            return new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
        }

        @Override public void close() {
            try { emf.close(); }
            finally {
                var jdbc = ThrowawayPostgres.jdbc();
                jdbc.update("DELETE FROM auth_mfa_challenge WHERE user_id=?", owner);
                jdbc.update("DELETE FROM auth_mfa_totp WHERE user_id=?", owner);
                jdbc.update("DELETE FROM auth_recovery_code WHERE user_id=?", owner);
            }
        }
    }
}
