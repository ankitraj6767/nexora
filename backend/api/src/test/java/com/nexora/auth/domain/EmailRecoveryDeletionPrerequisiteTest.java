package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.AccountSecurityAdapter;
import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.auth.infrastructure.MfaChallengeRepository;
import com.nexora.auth.infrastructure.PasswordResetRepository;
import com.nexora.auth.infrastructure.RecoveryCodeRepository;
import com.nexora.auth.infrastructure.TotpRepository;
import com.nexora.auth.infrastructure.WebauthnCredentialRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.RolePermissions;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.outbound.SmsProperties;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.security.api.LoginEventRecorder;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.domain.AccountLifecycleService;
import com.nexora.users.domain.DataRequestEntity;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.security.MessageDigest;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** Existing credential-recovery seam; no provider, mailbox, DB or JWT is contacted in this fixture. */
class EmailRecoveryDeletionPrerequisiteTest {
    private static final Instant NOW = Instant.parse("2026-12-17T12:30:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final UUID OWNER = UUID.fromString("00000000-0000-4000-8000-000000000001");
    private static final UUID OTHER = UUID.fromString("00000000-0000-4000-8000-000000000002");
    private static final UUID OAUTH_SESSION = UUID.fromString("00000000-0000-4000-8000-000000000003");
    private static final UUID FRESH_SESSION = UUID.fromString("00000000-0000-4000-8000-000000000004");
    private static final String EMAIL = "owner@example.test";
    private static final String NEW_PASSWORD = "locally generated fixture passphrase";
    private static final String SYNTHETIC_HASH = "synthetic-password-hash";
    private static final ClientContext CLIENT =
            new ClientContext("android", "1.0", "synthetic-device", "203.0.113.7", "synthetic", null);
    private static final AccountDirectory.Account ACCOUNT = new AccountDirectory.Account(
            OWNER, "verified.oauth", "Synthetic Owner", NexoraPrincipal.AccountState.ACTIVE,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "IN", "IN", false, false);

    private final CredentialRepository credentials = mock(CredentialRepository.class);
    private final PasswordResetRepository resets = mock(PasswordResetRepository.class);
    private final MfaChallengeRepository mfaChallenges = mock(MfaChallengeRepository.class);
    private final PasswordHasher hasher = mock(PasswordHasher.class);
    private final PasswordPolicy policy = mock(PasswordPolicy.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final TokenIssuer tokens = mock(TokenIssuer.class);
    private final RateLimiter limits = mock(RateLimiter.class);
    private final AuthMailer mailer = mock(AuthMailer.class);
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private final BreachedPasswordCheck breach = mock(BreachedPasswordCheck.class);
    private final AuthTexts texts = mock(AuthTexts.class);
    private final DataRequestRepository requests = mock(DataRequestRepository.class);
    private final LoginEventRecorder loginEvents = mock(LoginEventRecorder.class);
    private final DeviceChallengeIssuer devices = mock(DeviceChallengeIssuer.class);
    private final PasswordService recovery = new PasswordService(credentials, resets, hasher,
            policy, accounts, tokens, limits, mailer, events, breach, CLOCK, mock(OtpService.class),
            new SmsGate(texts, new SmsProperties(List.of("+91"), null, null), limits), texts, mfaChallenges);
    private final LoginService login = new LoginService(accounts, credentials, hasher,
            mock(TotpRepository.class), mock(RecoveryCodeRepository.class),
            mock(WebauthnCredentialRepository.class), mfaChallenges,
            tokens, limits, loginEvents, mailer, events, CLOCK, devices);
    private final AccountLifecycleService lifecycle = new AccountLifecycleService(
            requests, accounts, new AccountSecurityAdapter(credentials, hasher, tokens),
            new InMemoryObjectStorage(), PropertiesFixture.defaults(), CLOCK, limits,
            mock(ExportPartStore.class), events);

    @Test
    void verifiedOwnerCanRecoverFirstPasswordThenUseFreshOrdinarySignInAndConfirmDeletion() {
        // The exact persisted state of a new verified-email OAuth-only account.
        when(accounts.findByVerifiedEmail(EMAIL)).thenReturn(Optional.of(ACCOUNT));
        when(accounts.findById(OWNER)).thenReturn(Optional.of(ACCOUNT));
        when(accounts.lockStateForSecurityChange(OWNER)).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
        when(accounts.primaryEmailAddress(OWNER)).thenReturn(Optional.of(EMAIL));
        when(credentials.findById(OWNER)).thenReturn(Optional.empty());
        assertCode(ErrorCode.INVALID_CREDENTIALS,
                () -> lifecycle.requestDeletion(principal(OWNER, OAUTH_SESSION, "oauth"), NEW_PASSWORD, null));
        verifyNoInteractions(requests, tokens);

        recovery.requestReset(EMAIL, "en", CLIENT);
        verify(limits).consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET, RateLimiter.accountKey(EMAIL)),
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET, RateLimiter.ipKey(CLIENT.ipAddress()))));
        var sentToken = ArgumentCaptor.forClass(String.class);
        verify(mailer).sendPasswordResetLink(eq(EMAIL), sentToken.capture(), eq(Duration.ofMinutes(30)), eq("en"));
        var resetRow = ArgumentCaptor.forClass(PasswordResetEntity.class);
        verify(resets).save(resetRow.capture());
        var reset = resetRow.getValue();
        assertThat(reset.getUserId()).isEqualTo(OWNER);
        assertThat(reset.getExpiresAt()).isEqualTo(NOW.plus(Duration.ofMinutes(30)));
        String transientToken = sentToken.getValue();
        byte[] hash = Hashing.sha256(transientToken);
        when(resets.findByTokenHash(argThat(candidate -> candidate != null && MessageDigest.isEqual(hash, candidate))))
                .thenReturn(Optional.of(reset));
        when(resets.claimUsable(reset.getId(), NOW)).thenAnswer(invocation -> {
            reset.consume(NOW); // mock the database's conditional update for this fixture
            return 1;
        });

        assertCode(ErrorCode.TOKEN_INVALID, () -> recovery.confirmReset("unrelated-fixture-token", NEW_PASSWORD));
        verifyNoInteractions(tokens);
        when(hasher.hash(NEW_PASSWORD)).thenReturn(SYNTHETIC_HASH);
        when(hasher.currentParams()).thenReturn("fixture-argon2-parameters");
        when(hasher.matches(NEW_PASSWORD, SYNTHETIC_HASH)).thenReturn(true);
        when(breach.check(NEW_PASSWORD)).thenReturn(BreachedPasswordCheck.Result.CHECKED);
        recovery.confirmReset(transientToken, NEW_PASSWORD);
        assertThat(reset.getUsedAt()).isEqualTo(NOW);
        assertCode(ErrorCode.TOKEN_INVALID, () -> recovery.confirmReset(transientToken, NEW_PASSWORD));
        verify(policy).validate(NEW_PASSWORD, "verified.oauth", EMAIL);
        verify(mfaChallenges).supersedeForUser(OWNER, NOW);
        var saved = ArgumentCaptor.forClass(CredentialEntity.class);
        verify(credentials).save(saved.capture());
        assertThat(saved.getValue().getUserId()).isEqualTo(OWNER);
        assertThat(saved.getValue().getPasswordHash()).isEqualTo(SYNTHETIC_HASH);
        when(credentials.findById(OWNER)).thenReturn(Optional.of(saved.getValue()));

        // Only the already verified account can log in again. No OAuth bearer or reset token is the proof.
        var nextSession = new IssuedSession(FRESH_SESSION, "synthetic-access", NOW.plusSeconds(600), 600,
                "synthetic-refresh", NOW.plusSeconds(3600));
        when(tokens.openSession(OWNER, Set.of("pwd"), CLIENT)).thenReturn(nextSession);
        when(devices.challengeIfNeeded(ACCOUNT, "pwd", false, CLIENT)).thenReturn(Optional.empty());
        when(loginEvents.record(any())).thenReturn(new LoginEventRecorder.RecordedAttempt(FRESH_SESSION, false));
        assertThat(login.login(EMAIL, NEW_PASSWORD, CLIENT))
                .isInstanceOfSatisfying(LoginOutcome.Authenticated.class,
                        signedIn -> assertThat(signedIn.session().sessionId()).isEqualTo(FRESH_SESSION));
        verify(devices).challengeIfNeeded(ACCOUNT, "pwd", false, CLIENT);

        // The fixture supplies the principal for that fresh session. The JWT/filter itself belongs
        // in an actual native integration test, not in this domain test with synthetic sessions.
        assertCode(ErrorCode.INVALID_CREDENTIALS,
                () -> lifecycle.requestDeletion(principal(OTHER, UUID.randomUUID(), "pwd"), NEW_PASSWORD, null));
        verifyNoInteractions(requests);
        var scheduled = lifecycle.requestDeletion(principal(OWNER, FRESH_SESSION, "pwd"), NEW_PASSWORD, null);
        assertThat(scheduled.requestId()).isNotNull();
        assertThat(scheduled.effectiveAt()).isEqualTo(NOW.plus(DataRequestEntity.DELETION_GRACE));
        assertThat(scheduled.deactivatedNow()).isTrue();
        var request = ArgumentCaptor.forClass(DataRequestEntity.class);
        verify(requests).saveAndFlush(request.capture());
        assertThat(request.getValue().getUserId()).isEqualTo(OWNER);
        assertThat(request.getValue().getId()).isEqualTo(scheduled.requestId());
        verify(accounts).transitionState(eq(OWNER), eq(NexoraPrincipal.AccountState.DELETION_PENDING),
                anyString(), eq(NOW));
        verify(limits, times(2)).consumeOrThrow(RateLimitPolicy.PASSWORD_CONFIRM, RateLimiter.userKey(OWNER));
        verify(limits).consumeOrThrow(RateLimitPolicy.PASSWORD_CONFIRM, RateLimiter.userKey(OTHER));

        var order = inOrder(tokens);
        order.verify(tokens).revokeAllSessions(OWNER, null, "PASSWORD_RESET");
        order.verify(tokens).openSession(OWNER, Set.of("pwd"), CLIENT);
        order.verify(tokens).revokeAllSessions(OWNER, null, "ACCOUNT_DELETION_REQUESTED");
    }

    @Test
    void anUnverifiedAddressCannotReceiveAResetOrAcquireACredential() {
        when(accounts.findByVerifiedEmail(EMAIL)).thenReturn(Optional.empty());

        recovery.requestReset(EMAIL, "en", CLIENT);

        verify(limits).consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET, RateLimiter.accountKey(EMAIL)),
                RateLimiter.Bucket.of(RateLimitPolicy.PASSWORD_RESET, RateLimiter.ipKey(CLIENT.ipAddress()))));
        verifyNoInteractions(mailer, resets, credentials, tokens, requests);
    }

    @Test
    void anExpiredRecoveryTokenCannotAcquireACredential() {
        String expiredToken = "expired-synthetic-recovery-token";
        byte[] hash = Hashing.sha256(expiredToken);
        var expired = new PasswordResetEntity(UUID.randomUUID(), OWNER, hash, CLIENT.ipAddress(),
                NOW.minus(Duration.ofHours(1)), NOW.minus(Duration.ofMinutes(30)));
        when(resets.findByTokenHash(argThat(candidate -> candidate != null && MessageDigest.isEqual(hash, candidate))))
                .thenReturn(Optional.of(expired));

        assertCode(ErrorCode.TOKEN_EXPIRED, () -> recovery.confirmReset(expiredToken, NEW_PASSWORD));
        assertThat(expired.getUsedAt()).isNull();
        verifyNoInteractions(credentials, tokens, requests, mailer);
    }

    private static NexoraPrincipal principal(UUID user, UUID session, String method) {
        var roles = Set.of(Role.USER);
        return new NexoraPrincipal(user, session, roles, RolePermissions.expand(roles),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(method), null, null, "en", "IN");
    }

    private static void assertCode(ErrorCode code, org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class,
                error -> assertThat(error.code()).isEqualTo(code));
    }
}
