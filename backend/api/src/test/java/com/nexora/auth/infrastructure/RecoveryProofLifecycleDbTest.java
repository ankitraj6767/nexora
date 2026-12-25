package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.outbound.SmsProperties;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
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
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual transaction/guard behavior on disposable PostgreSQL, synthetic account and mocked providers only. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class RecoveryProofLifecycleDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final String OLD_EMAIL = "old-fixture@example.invalid";
    private static final String NEW_EMAIL = "new-fixture@example.invalid";
    private static final String NEW_PASSWORD = "synthetic new passphrase";
    private static final ClientContext CLIENT = new ClientContext("web", "fixture", "fixture-device", null, null, null);

    @Test void concurrentEmailRecoveryClaimsOneReceiptAndRevokesOtherProofs() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var selected = f.seedLink();
            var other = f.seedLink();
            UUID sms = f.seedRecoveryCode();
            UUID mfa = f.seedMfaTicket();
            CountDownLatch go = new CountDownLatch(1);
            var first = pool.submit(() -> resetAfter(go, f, selected.token()));
            var second = pool.submit(() -> resetAfter(go, f, selected.token()));
            go.countDown();
            assertThat(List.of(first.get(10, TimeUnit.SECONDS), second.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(f.link(selected.id()).getUsedAt()).isEqualTo(NOW);
            assertThat(f.link(other.id()).getUsedAt()).isEqualTo(NOW);
            assertThat(f.code(sms).getConsumedAt()).isEqualTo(NOW);
            assertThat(f.ticket(mfa).getConsumedAt()).isEqualTo(NOW);
            assertThat(f.tx.execute(s -> f.credentials.findById(f.owner)).orElseThrow().getPasswordHash())
                    .isEqualTo("fixture-new-hash");
            verify(f.tokens, times(1)).revokeAllSessions(f.owner, null, "PASSWORD_RESET");
            verifyNoInteractions(f.mailer, f.texts);
        }
    }

    @Test void aRejectedPasswordRollsBackTheClaimAndDoesNotRevokeOtherProofs() {
        try (var f = new Fixture()) {
            var selected = f.seedLink();
            var other = f.seedLink();
            UUID sms = f.seedRecoveryCode();
            UUID mfa = f.seedMfaTicket();
            doThrow(new NexoraException(ErrorCode.VALIDATION_FAILED)).when(f.policy)
                    .validate(eq(NEW_PASSWORD), anyString(), any());
            assertCode(ErrorCode.VALIDATION_FAILED, () -> f.confirm(selected.token()));
            assertThat(f.link(selected.id()).getUsedAt()).isNull();
            assertThat(f.link(other.id()).getUsedAt()).isNull();
            assertThat(f.code(sms).getConsumedAt()).isNull();
            assertThat(f.ticket(mfa).getConsumedAt()).isNull();
            verifyNoInteractions(f.tokens);
            doNothing().when(f.policy).validate(eq(NEW_PASSWORD), anyString(), any());
            f.confirm(selected.token());
            assertThat(f.link(selected.id()).getUsedAt()).isNotNull();
            assertThat(f.link(other.id()).getUsedAt()).isNotNull();
            assertThat(f.code(sms).getConsumedAt()).isNotNull();
            assertThat(f.ticket(mfa).getConsumedAt()).isNotNull();
        }
    }

    @Test void passwordChangeRevokesPriorEmailAndSmsRecoveryProofsAndKeepsCurrentSession() {
        try (var f = new Fixture()) {
            var link = f.seedLink();
            UUID sms = f.seedRecoveryCode();
            UUID mfa = f.seedMfaTicket();
            f.tx.executeWithoutResult(s -> f.em.persist(new CredentialEntity(f.owner,
                    "fixture-old-hash", "{\"m\":19456,\"t\":2,\"p\":1}", NOW.minusSeconds(30))));
            when(f.hasher.matches("synthetic old passphrase", "fixture-old-hash")).thenReturn(true);
            var actor = f.principal();
            f.tx.executeWithoutResult(s -> f.passwords.changePassword(actor, "synthetic old passphrase", NEW_PASSWORD));
            assertThat(f.link(link.id()).getUsedAt()).isEqualTo(NOW);
            assertThat(f.code(sms).getConsumedAt()).isEqualTo(NOW);
            assertThat(f.ticket(mfa).getConsumedAt()).isEqualTo(NOW);
            verify(f.tokens).revokeAllSessions(f.owner, actor.sessionId(), "PASSWORD_CHANGED");
            assertCode(ErrorCode.TOKEN_INVALID, () -> f.confirm(link.token()));
        }
    }

    @Test void primaryEmailChangeRevokesOldProofsAndAnOverlappingRequestRechecksTheAddress() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var link = f.seedLink();
            UUID sms = f.seedRecoveryCode();
            UUID mfa = f.seedMfaTicket();
            var challenge = mock(OtpChallengeEntity.class);
            when(challenge.getUserId()).thenReturn(f.owner);
            doReturn(challenge).when(f.otp).verify(eq(OtpChallengeEntity.Purpose.CONTACT_CHANGE), eq(NEW_EMAIL), anyString());
            UUID change = UUID.randomUUID();
            var currentAddress = new AtomicReference<>(OLD_EMAIL);
            var insideSwap = new CountDownLatch(1);
            var requestLookedUpOld = new CountDownLatch(1);
            when(f.accounts.findByVerifiedEmail(OLD_EMAIL)).thenAnswer(invocation -> {
                boolean current = OLD_EMAIL.equals(currentAddress.get());
                if (current) requestLookedUpOld.countDown();
                return current ? Optional.of(f.account) : Optional.empty();
            });
            when(f.accounts.completePrimaryEmailChange(f.owner, change, NEW_EMAIL, NOW)).thenAnswer(invocation -> {
                // The identity-owned row lock is held. Allow a concurrent normal recovery request
                // to see the old address before this transaction completes the contact change.
                insideSwap.countDown();
                if (!requestLookedUpOld.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("fixture timeout");
                currentAddress.set(NEW_EMAIL);
                return OLD_EMAIL;
            });
            var contact = new ContactChangeService(f.otp, f.accounts, f.mailer, mock(SessionService.class),
                    f.limits, f.events, CLOCK, f.resets, f.mfaChallenges);
            var swapping = pool.submit(() -> f.tx.execute(s ->
                    contact.confirmEmailChange(f.principal(), change, NEW_EMAIL, "fixture", CLIENT)));
            assertThat(insideSwap.await(10, TimeUnit.SECONDS)).isTrue();
            var oldRequest = pool.submit(() -> f.tx.executeWithoutResult(s ->
                    f.passwords.requestReset(OLD_EMAIL, "en", CLIENT)));
            swapping.get(10, TimeUnit.SECONDS);
            oldRequest.get(10, TimeUnit.SECONDS);
            assertThat(f.link(link.id()).getUsedAt()).isEqualTo(NOW);
            assertThat(f.code(sms).getConsumedAt()).isEqualTo(NOW);
            assertThat(f.ticket(mfa).getConsumedAt()).isEqualTo(NOW);
            verify(f.mailer, never()).sendPasswordResetLink(anyString(), anyString(), any(), anyString());
            assertCode(ErrorCode.TOKEN_INVALID, () -> f.confirm(link.token()));
        }
    }

    @Test void previouslyIssuedLinkAfterRecordedEmailChangeOrRestrictedStateCannotWriteCredential() {
        try (var f = new Fixture()) {
            var link = f.seedLink();
            when(f.accounts.lastCompletedContactChange(f.owner, "EMAIL")).thenReturn(Optional.of(NOW.minusSeconds(5)));
            assertCode(ErrorCode.TOKEN_INVALID, () -> f.confirm(link.token()));
            assertThat(f.link(link.id()).getUsedAt()).isNull();
            when(f.accounts.lastCompletedContactChange(f.owner, "EMAIL")).thenReturn(Optional.empty());
            f.tx.executeWithoutResult(s -> f.em.find(UserEntity.class, f.owner)
                    .changeState(NexoraPrincipal.AccountState.BANNED, NOW));
            // The public lookup fixture still says ACTIVE; the actual locked database state wins.
            assertCode(ErrorCode.TOKEN_INVALID, () -> f.confirm(link.token()));
            assertThat(f.tx.<Optional<CredentialEntity>>execute(s -> f.credentials.findById(f.owner))).isEmpty();
            verifyNoInteractions(f.tokens);
        }
    }

    private static boolean resetAfter(CountDownLatch go, Fixture fixture, String token) throws InterruptedException {
        if (!go.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("fixture timeout");
        try { fixture.confirm(token); return true; }
        catch (NexoraException ex) {
            assertThat(ex.code()).isEqualTo(ErrorCode.TOKEN_INVALID);
            return false;
        }
    }

    private static void assertCode(ErrorCode code, org.assertj.core.api.ThrowableAssert.ThrowingCallable action) {
        assertThatThrownBy(action).isInstanceOfSatisfying(NexoraException.class,
                ex -> assertThat(ex.code()).isEqualTo(code));
    }

    private record Link(UUID id, String token) {
        @Override public String toString() { return "Synthetic link receipt"; }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID();
        final String handle = "fixture" + owner.toString().replace("-", "").substring(0, 12);
        final AccountDirectory.Account account = new AccountDirectory.Account(owner, handle, "Synthetic fixture",
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                "en", "UTC", "ROW", null, false, false);
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final PasswordResetRepository resets;
        final OtpChallengeRepository challenges;
        final CredentialRepository credentials;
        final MfaChallengeRepository mfaChallenges;
        final AccountDirectory accounts = mock(AccountDirectory.class);
        final TokenIssuer tokens = mock(TokenIssuer.class);
        final AuthMailer mailer = mock(AuthMailer.class);
        final AuthTexts texts = mock(AuthTexts.class);
        final DomainEventPublisher events = mock(DomainEventPublisher.class);
        final RateLimiter limits = mock(RateLimiter.class);
        final PasswordHasher hasher = mock(PasswordHasher.class);
        final PasswordPolicy policy = mock(PasswordPolicy.class);
        final OtpService otp;
        final PasswordService passwords;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            var cfg = new Configuration().addAnnotatedClass(UserEntity.class)
                    .addAnnotatedClass(com.nexora.identity.domain.UserRoleEntity.class)
                    .addAnnotatedClass(PasswordResetEntity.class).addAnnotatedClass(OtpChallengeEntity.class)
                    .addAnnotatedClass(CredentialEntity.class).addAnnotatedClass(MfaChallengeEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var users = factory.getRepository(UserRepository.class);
            resets = factory.getRepository(PasswordResetRepository.class);
            challenges = factory.getRepository(OtpChallengeRepository.class);
            credentials = factory.getRepository(CredentialRepository.class);
            mfaChallenges = factory.getRepository(MfaChallengeRepository.class);
            tx.executeWithoutResult(s -> {
                var user = UserEntity.register(owner, handle, "Synthetic fixture", LocalDate.of(1990, 1, 1),
                        "ROW", null, "en", "UTC", NOW.minusSeconds(60));
                user.activate(NOW.minusSeconds(60));
                em.persist(user);
            });
            when(accounts.lockStateForSecurityChange(owner)).thenAnswer(invocation ->
                    users.lockStateForSecurityChange(owner).map(NexoraPrincipal.AccountState::valueOf));
            when(accounts.findById(owner)).thenReturn(Optional.of(account));
            when(accounts.primaryEmailAddress(owner)).thenReturn(Optional.of(OLD_EMAIL));
            when(accounts.lastCompletedContactChange(owner, "EMAIL")).thenReturn(Optional.empty());
            when(hasher.hash(NEW_PASSWORD)).thenReturn("fixture-new-hash");
            when(hasher.currentParams()).thenReturn("{\"m\":19456,\"t\":2,\"p\":1}");
            var breach = mock(BreachedPasswordCheck.class);
            when(breach.check(NEW_PASSWORD)).thenReturn(BreachedPasswordCheck.Result.CHECKED);
            otp = spy(new OtpService(challenges, mock(AttemptLedger.class), CLOCK, PropertiesFixture.defaults()));
            passwords = new PasswordService(credentials, resets, hasher, policy, accounts, tokens, limits, mailer,
                    events, breach, CLOCK, otp, new SmsGate(texts, new SmsProperties(List.of("+91"), null, null), limits), texts, mfaChallenges);
        }

        Link seedLink() {
            UUID id = UUID.randomUUID();
            String token = "synthetic-" + UUID.randomUUID();
            tx.executeWithoutResult(s -> em.persist(new PasswordResetEntity(id, owner, Hashing.sha256(token),
                    null, NOW.minusSeconds(10), NOW.plusSeconds(60))));
            return new Link(id, token);
        }

        UUID seedRecoveryCode() {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(s -> em.persist(new OtpChallengeEntity(id, owner,
                    OtpChallengeEntity.Purpose.ACCOUNT_RECOVERY, OtpChallengeEntity.Channel.SMS,
                    Hashing.sha256("fixture-destination-" + id), Hashing.sha256("fixture-code-" + id),
                    (short) 5, NOW.minusSeconds(10), NOW.plusSeconds(60))));
            return id;
        }

        UUID seedMfaTicket() {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(s -> em.persist(new MfaChallengeEntity(id, owner,
                    Hashing.sha256("fixture-mfa-" + id), CLIENT, NOW.minusSeconds(10), NOW.plusSeconds(60))));
            return id;
        }
        MfaChallengeEntity ticket(UUID id) { return tx.execute(s -> mfaChallenges.findById(id).orElseThrow()); }

        void confirm(String token) { tx.executeWithoutResult(s -> passwords.confirmReset(token, NEW_PASSWORD)); }

        PasswordResetEntity link(UUID id) { return tx.execute(s -> resets.findById(id).orElseThrow()); }
        OtpChallengeEntity code(UUID id) { return tx.execute(s -> challenges.findById(id).orElseThrow()); }

        NexoraPrincipal principal() {
            return new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    Set.of(), null, null, "en", null);
        }

        @Override public void close() {
            try { emf.close(); }
            finally {
                var jdbc = ThrowawayPostgres.jdbc();
                jdbc.update("DELETE FROM auth_mfa_challenge WHERE user_id=?", owner);
                jdbc.update("DELETE FROM auth_otp_challenge WHERE user_id=?", owner);
                jdbc.update("DELETE FROM auth_password_reset WHERE user_id=?", owner);
                jdbc.update("DELETE FROM auth_credential WHERE user_id=?", owner);
                jdbc.update("DELETE FROM identity_user WHERE id=?", owner);
            }
        }
    }
}
