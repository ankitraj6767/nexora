package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.MfaChallengeRepository;
import com.nexora.auth.infrastructure.SessionRepository;
import com.nexora.auth.infrastructure.WebauthnChallengeRepository;
import com.nexora.auth.infrastructure.WebauthnCredentialRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.security.api.LoginEventRecorder;
import com.nexora.security.domain.LoginEventEntity;
import com.webauthn4j.converter.AttestedCredentialDataConverter;
import com.webauthn4j.converter.util.ObjectConverter;
import com.webauthn4j.data.attestation.authenticator.AAGUID;
import com.webauthn4j.data.attestation.authenticator.AttestedCredentialData;
import com.webauthn4j.data.attestation.authenticator.EC2COSEKey;
import com.webauthn4j.data.attestation.statement.COSEAlgorithmIdentifier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mockito;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The passwordless passkey ceremony ({@code POST /auth/webauthn/login/options} then {@code /login}) as a state
 * machine, with real cryptography.
 *
 * <p>Nothing about the signature is stubbed: each test holds a P-256 key pair, stores its public half the way
 * enrolment does, and signs {@code authenticatorData || SHA-256(clientDataJSON)} exactly as an authenticator would.
 * The library's verification therefore runs for real, which is what makes "the counter regressed" and "the
 * signature is fine but the account is banned" distinguishable cases rather than two mocks returning different
 * values. The repositories are in-memory fakes, so single use is a property of the stored rows rather than of a
 * stub's answer.
 */
class PasskeySignInCeremonyTest {

    private static final String RP_ID = "nexora.test";
    private static final String ORIGIN = "https://nexora.test";
    private static final Instant NOW = Instant.parse("2026-05-01T09:00:00Z");

    private final WebauthnCredentialRepository credentials = Mockito.mock(WebauthnCredentialRepository.class);
    private final WebauthnChallengeRepository challenges = Mockito.mock(WebauthnChallengeRepository.class);
    private final LoginService loginService = Mockito.mock(LoginService.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    private final LoginEventRecorder loginEvents = Mockito.mock(LoginEventRecorder.class);
    private final MutableClock clock = new MutableClock(NOW);

    /** The fake {@code auth_webauthn_challenge}: rows by id, and the ids that have been spent. */
    private final Map<UUID, WebauthnChallengeEntity> ceremonies = new LinkedHashMap<>();
    private final Set<UUID> spent = new HashSet<>();

    private final UUID userId = UUID.randomUUID();
    private final byte[] credentialId = random(32);
    private final KeyPair keys = keyPair();
    private final ClientContext client = new ClientContext("web", "1.0.0", "device-1", "203.0.113.7",
            "Mozilla/5.0", null);

    private WebauthnService service;
    private WebauthnCredentialEntity stored;

    @BeforeEach
    void setUp() {
        NexoraProperties properties = Mockito.mock(NexoraProperties.class);
        // require-user-verification is false on purpose: the passwordless ceremony must require it anyway.
        when(properties.webauthn()).thenReturn(new NexoraProperties.Webauthn(
                RP_ID, "Test", List.of(ORIGIN), Duration.ofMinutes(2), false));

        when(challenges.save(any(WebauthnChallengeEntity.class))).thenAnswer(invocation -> {
            WebauthnChallengeEntity row = invocation.getArgument(0);
            ceremonies.put(row.getId(), row);
            return row;
        });
        when(challenges.findByChallengeAndConsumedAtIsNull(any())).thenAnswer(invocation -> {
            byte[] wanted = invocation.getArgument(0);
            return ceremonies.values().stream()
                    .filter(row -> !spent.contains(row.getId()) && Arrays.equals(row.getChallenge(), wanted))
                    .findFirst();
        });
        when(challenges.markConsumed(any(), any())).thenAnswer(invocation ->
                spent.add(invocation.getArgument(0)) ? 1 : 0);

        stored = credential(0);
        when(credentials.findByCredentialId(any())).thenAnswer(invocation ->
                Arrays.equals(invocation.getArgument(0), credentialId) ? Optional.of(stored) : Optional.empty());

        when(loginService.accountById(userId)).thenReturn(Optional.of(account(NexoraPrincipal.AccountState.ACTIVE)));
        when(loginService.passkeySignIn(any(), any())).thenReturn(new LoginOutcome.Authenticated(null, false, false));

        service = new WebauthnService(credentials, challenges, Mockito.mock(MfaChallengeRepository.class),
                Mockito.mock(SessionRepository.class), Mockito.mock(AccountDirectory.class), loginService,
                Mockito.mock(AttemptLedger.class), new WebauthnCeremonyLedger(challenges), rateLimiter, loginEvents,
                Mockito.mock(DomainEventPublisher.class), clock, properties);
    }

    // ------------------------------------------------------------------ options

    @Nested
    @DisplayName("options")
    class Options {

        @Test
        @DisplayName("name no credentials, require user verification, and store an account-less, device-bound nonce")
        void shape() {
            WebauthnService.AssertionOptions options = service.beginPasskeySignIn(client);

            assertThat(options.allowCredentials()).isEmpty();
            assertThat(options.userVerification()).isEqualTo("required");
            assertThat(options.rpId()).isEqualTo(RP_ID);

            assertThat(ceremonies).hasSize(1);
            WebauthnChallengeEntity row = ceremonies.values().iterator().next();
            assertThat(row.getUserId()).as("nobody is identified yet").isNull();
            assertThat(row.getMfaChallengeId()).isNull();
            assertThat(row.getCeremony()).isEqualTo(WebauthnChallengeEntity.Ceremony.ASSERTION);
            assertThat(row.getDeviceIdHash()).isEqualTo(client.deviceIdHash());
            assertThat(row.getExpiresAt()).isEqualTo(NOW.plus(Duration.ofMinutes(5)));
            assertThat(Base64.getUrlDecoder().decode(options.challenge())).isEqualTo(row.getChallenge());
        }

        @Test
        @DisplayName("are metered per IP+device and per IP before anything is written")
        void meteredFirst() {
            service.beginPasskeySignIn(client);

            InOrder order = Mockito.inOrder(rateLimiter, challenges);
            @SuppressWarnings("unchecked")
            ArgumentCaptor<List<RateLimiter.Bucket>> buckets = ArgumentCaptor.forClass(List.class);
            order.verify(rateLimiter).consumeAllOrThrow(buckets.capture());
            order.verify(challenges).save(any(WebauthnChallengeEntity.class));
            assertThat(buckets.getValue()).extracting(RateLimiter.Bucket::policy)
                    .containsExactly(RateLimitPolicy.PASSKEY_SIGN_IN, RateLimitPolicy.PASSKEY_SIGN_IN_PER_IP);
            assertThat(buckets.getValue().get(0).key()).contains("203.0.113.7").contains("device-1");
            assertThat(buckets.getValue().get(1).key()).isEqualTo(RateLimiter.ipKey("203.0.113.7"));
        }

        @Test
        @DisplayName("a spent budget refuses with 429 and writes no ceremony")
        void throttled() {
            doThrow(NexoraException.rateLimited(60)).when(rateLimiter).consumeAllOrThrow(anyList());

            assertThatThrownBy(() -> service.beginPasskeySignIn(client))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.RATE_LIMITED));
            assertThat(ceremonies).isEmpty();
        }
    }

    // ------------------------------------------------------------------ the policy

    @Test
    @DisplayName("both limiters are registered policies, and both fail closed")
    void policiesRegisteredFailClosed() {
        assertThat(EffectiveLimits.allPolicies())
                .contains(RateLimitPolicy.PASSKEY_SIGN_IN, RateLimitPolicy.PASSKEY_SIGN_IN_PER_IP);
        assertThat(RateLimitPolicy.PASSKEY_SIGN_IN.failMode()).isEqualTo(RateLimitPolicy.FailMode.CLOSED);
        assertThat(RateLimitPolicy.PASSKEY_SIGN_IN_PER_IP.failMode()).isEqualTo(RateLimitPolicy.FailMode.CLOSED);
        // Distinct buckets from the password limiters, so neither flow can exhaust the other.
        assertThat(RateLimitPolicy.PASSKEY_SIGN_IN.name())
                .isNotIn(RateLimitPolicy.LOGIN_PER_IP.name(), RateLimitPolicy.MFA_VERIFY.name());
    }

    // ------------------------------------------------------------------ completion

    @Nested
    @DisplayName("completion")
    class Completion {

        @Test
        @DisplayName("a signed assertion from a registered passkey signs in through LoginService")
        void signsIn() {
            byte[] challenge = begin();

            LoginOutcome outcome = service.completePasskeySignIn(sign(challenge, 1, handle(userId)), client);

            assertThat(outcome).isInstanceOf(LoginOutcome.Authenticated.class);
            verify(loginService).passkeySignIn(eq(account(NexoraPrincipal.AccountState.ACTIVE)), eq(client));
            assertThat(stored.getSignCount()).isEqualTo(1);
            assertThat(stored.getLastVerifiedAt()).isEqualTo(NOW);
        }

        @Test
        @DisplayName("the nonce is single-use: replaying the same signed response is refused")
        void singleUse() {
            byte[] challenge = begin();
            String response = sign(challenge, 1, handle(userId));
            service.completePasskeySignIn(response, client);

            assertRefused(() -> service.completePasskeySignIn(response, client));
            verify(loginService, times(1)).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("a failed attempt still spends the nonce, so a second try against it is refused too")
        void spentEvenWhenRefused() {
            byte[] challenge = begin();
            String forged = signWith(keyPair(), challenge, 1, handle(userId));
            assertRefused(() -> service.completePasskeySignIn(forged, client));

            assertRefused(() -> service.completePasskeySignIn(sign(challenge, 1, handle(userId)), client));
            verify(loginService, never()).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("an expired nonce is refused before any credential is looked up")
        void expired() {
            byte[] challenge = begin();
            clock.advance(Duration.ofMinutes(5).plusSeconds(1));

            assertRefused(() -> service.completePasskeySignIn(sign(challenge, 1, handle(userId)), client));
            verify(credentials, never()).findByCredentialId(any());
            verify(loginService, never()).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("an unknown credential gets exactly the answer a bad signature gets")
        void unknownCredentialIsUniform() {
            byte[] first = begin();
            NexoraException unknown = refusal(() -> service.completePasskeySignIn(
                    signFor(random(32), keys, first, 1, handle(userId)), client));

            byte[] second = begin();
            NexoraException badSignature = refusal(() -> service.completePasskeySignIn(
                    signWith(keyPair(), second, 1, handle(userId)), client));

            assertThat(unknown.code()).isEqualTo(ErrorCode.PASSKEY_NOT_ACCEPTED);
            assertThat(unknown.code()).isEqualTo(badSignature.code());
            assertThat(unknown.getMessage()).isEqualTo(badSignature.getMessage());

            ArgumentCaptor<LoginEventRecorder.Attempt> attempts =
                    ArgumentCaptor.forClass(LoginEventRecorder.Attempt.class);
            verify(loginEvents, times(2)).record(attempts.capture());
            LoginEventRecorder.Attempt noAccount = attempts.getAllValues().get(0);
            assertThat(noAccount.userId()).isNull();
            assertThat(noAccount.outcome()).isEqualTo(LoginEventEntity.Outcome.FAILED_UNKNOWN_ACCOUNT);
            assertThat(noAccount.method()).isEqualTo("webauthn");
            // Never a lockout-counting outcome: credential ids are not secret, so failures against one must not
            // be able to lock its owner out of password sign-in.
            assertThat(attempts.getAllValues()).extracting(LoginEventRecorder.Attempt::outcome)
                    .doesNotContain(LoginEventEntity.Outcome.FAILED_CREDENTIALS);
        }

        @Test
        @DisplayName("a genuinely signed assertion whose counter went backwards is refused as a clone")
        void counterRegression() {
            stored = credential(10);
            byte[] challenge = begin();

            assertRefused(() -> service.completePasskeySignIn(sign(challenge, 5, handle(userId)), client));

            assertThat(stored.getSignCount()).as("the stored counter is not moved backwards").isEqualTo(10);
            ArgumentCaptor<LoginEventRecorder.Attempt> attempt =
                    ArgumentCaptor.forClass(LoginEventRecorder.Attempt.class);
            verify(loginEvents).record(attempt.capture());
            assertThat(attempt.getValue().failureReason()).isEqualTo("WEBAUTHN_COUNTER_REGRESSION");
            assertThat(attempt.getValue().userId()).isEqualTo(userId);
            verify(loginService, never()).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("a synced passkey whose counter stays at zero is not mistaken for a clone")
        void zeroCounterIsNormal() {
            byte[] challenge = begin();

            service.completePasskeySignIn(sign(challenge, 0, handle(userId)), client);

            verify(loginService).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("a banned account is refused after the signature verifies, and no session is opened")
        void disabledAccount() {
            when(loginService.accountById(userId))
                    .thenReturn(Optional.of(account(NexoraPrincipal.AccountState.BANNED)));
            byte[] challenge = begin();

            assertThatThrownBy(() -> service.completePasskeySignIn(sign(challenge, 1, handle(userId)), client))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.ACCOUNT_RESTRICTED));
            verify(loginService, never()).passkeySignIn(any(), any());
            ArgumentCaptor<LoginEventRecorder.Attempt> attempt =
                    ArgumentCaptor.forClass(LoginEventRecorder.Attempt.class);
            verify(loginEvents).record(attempt.capture());
            assertThat(attempt.getValue().outcome()).isEqualTo(LoginEventEntity.Outcome.FAILED_STATE);
        }

        @Test
        @DisplayName("an account under the login lockout is refused, as the other sign-in routes refuse it")
        void lockedOut() {
            when(loginService.lockedOut(userId)).thenReturn(true);
            byte[] challenge = begin();

            assertThatThrownBy(() -> service.completePasskeySignIn(sign(challenge, 1, handle(userId)), client))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.RATE_LIMITED));
            verify(loginService, never()).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("a user handle naming another account, or none at all, is refused")
        void userHandleMustMatch() {
            byte[] first = begin();
            assertRefused(() -> service.completePasskeySignIn(sign(first, 1, handle(UUID.randomUUID())), client));

            byte[] second = begin();
            assertRefused(() -> service.completePasskeySignIn(sign(second, 1, null), client));

            verify(loginService, never()).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("a second-factor ceremony, which names its account, cannot open a session on its own")
        void secondFactorCeremonyRefused() {
            byte[] challenge = random(32);
            ceremonies.put(UUID.randomUUID(), new WebauthnChallengeEntity(UUID.randomUUID(), userId, challenge,
                    WebauthnChallengeEntity.Ceremony.ASSERTION, UUID.randomUUID(), client.deviceIdHash(),
                    NOW, NOW.plus(Duration.ofMinutes(5))));

            assertRefused(() -> service.completePasskeySignIn(sign(challenge, 1, handle(userId)), client));
            assertThat(spent).as("another flow's ceremony is left for that flow").isEmpty();
            verify(loginService, never()).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("a ceremony started on one device and answered from another is refused and spent")
        void otherDevice() {
            byte[] challenge = begin();
            ClientContext elsewhere = new ClientContext("web", "1.0.0", "device-2", "203.0.113.7", null, null);

            assertRefused(() -> service.completePasskeySignIn(sign(challenge, 1, handle(userId)), elsewhere));
            assertRefused(() -> service.completePasskeySignIn(sign(challenge, 1, handle(userId)), client));
            verify(loginService, never()).passkeySignIn(any(), any());
        }

        @Test
        @DisplayName("a throttled completion is refused before the response is even parsed")
        void throttled() {
            doThrow(NexoraException.rateLimited(60)).when(rateLimiter).consumeAllOrThrow(anyList());

            assertThatThrownBy(() -> service.completePasskeySignIn("{}", client))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.RATE_LIMITED));
            verifyNoInteractions(challenges, credentials);
        }
    }

    // ------------------------------------------------------------------ enrolment

    @Test
    @DisplayName("enrolment asks for a discoverable credential, preferred rather than required")
    void enrolmentPrefersResidentKey() {
        assertThat(WebauthnService.RESIDENT_KEY).isEqualTo("preferred");
    }

    // ------------------------------------------------------------------ helpers

    private byte[] begin() {
        WebauthnService.AssertionOptions options = service.beginPasskeySignIn(client);
        return Base64.getUrlDecoder().decode(options.challenge());
    }

    private void assertRefused(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThat(refusal(call).code()).isEqualTo(ErrorCode.PASSKEY_NOT_ACCEPTED);
    }

    private static NexoraException refusal(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        Throwable thrown = org.assertj.core.api.Assertions.catchThrowable(call);
        assertThat(thrown).isInstanceOf(NexoraException.class);
        return (NexoraException) thrown;
    }

    private AccountDirectory.Account account(NexoraPrincipal.AccountState state) {
        return new AccountDirectory.Account(userId, "someone", "Someone", state,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en-IN", "Asia/Kolkata", "IN", "IN", false, false);
    }

    /** A credential stored the way {@code finishRegistration} stores one: the whole AttestedCredentialData. */
    private WebauthnCredentialEntity credential(long signCount) {
        AttestedCredentialData attested = new AttestedCredentialData(AAGUID.ZERO, credentialId,
                EC2COSEKey.create((ECPublicKey) keys.getPublic(), COSEAlgorithmIdentifier.ES256));
        byte[] serialised = new AttestedCredentialDataConverter(new ObjectConverter()).convert(attested);
        return WebauthnCredentialEntity.register(UUID.randomUUID(), userId, credentialId, serialised, signCount,
                List.of("internal"), "Test key", false, null, true, "none", false, NOW.minusSeconds(3600));
    }

    private String sign(byte[] challenge, long counter, byte[] userHandle) {
        return signFor(credentialId, keys, challenge, counter, userHandle);
    }

    private String signWith(KeyPair signer, byte[] challenge, long counter, byte[] userHandle) {
        return signFor(credentialId, signer, challenge, counter, userHandle);
    }

    /**
     * An {@code AuthenticationResponseJSON}, produced the way a platform authenticator produces one: user present
     * and verified, not backup-eligible, signing {@code authenticatorData || SHA-256(clientDataJSON)} with ES256.
     */
    private static String signFor(byte[] id, KeyPair signer, byte[] challenge, long counter, byte[] userHandle) {
        try {
            byte[] clientData = ("{\"type\":\"webauthn.get\",\"challenge\":\"" + b64(challenge)
                    + "\",\"origin\":\"" + ORIGIN + "\",\"crossOrigin\":false}").getBytes(StandardCharsets.UTF_8);
            ByteBuffer authenticatorData = ByteBuffer.allocate(37);
            authenticatorData.put(sha256(RP_ID.getBytes(StandardCharsets.UTF_8)));
            authenticatorData.put((byte) 0x05); // UP | UV
            authenticatorData.putInt((int) counter);
            byte[] authData = authenticatorData.array();

            Signature signature = Signature.getInstance("SHA256withECDSA");
            signature.initSign(signer.getPrivate());
            signature.update(authData);
            signature.update(sha256(clientData));

            return "{\"id\":\"" + b64(id) + "\",\"rawId\":\"" + b64(id) + "\",\"type\":\"public-key\","
                    + "\"authenticatorAttachment\":\"platform\",\"clientExtensionResults\":{},"
                    + "\"response\":{\"clientDataJSON\":\"" + b64(clientData) + "\","
                    + "\"authenticatorData\":\"" + b64(authData) + "\","
                    + "\"signature\":\"" + b64(signature.sign()) + "\","
                    + "\"userHandle\":" + (userHandle == null ? "null" : "\"" + b64(userHandle) + "\"") + "}}";
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The user handle enrolment writes: the account id's sixteen bytes. */
    private static byte[] handle(UUID id) {
        return ByteBuffer.allocate(16).putLong(id.getMostSignificantBits())
                .putLong(id.getLeastSignificantBits()).array();
    }

    private static KeyPair keyPair() {
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
            generator.initialize(new ECGenParameterSpec("secp256r1"));
            return generator.generateKeyPair();
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] sha256(byte[] value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value);
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] random(int length) {
        byte[] bytes = new byte[length];
        new java.security.SecureRandom().nextBytes(bytes);
        return bytes;
    }

    private static String b64(byte[] value) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }

    /** A clock the expiry test can move. */
    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration by) {
            now = now.plus(by);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
