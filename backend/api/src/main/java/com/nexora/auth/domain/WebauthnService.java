package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.MfaChallengeRepository;
import com.nexora.auth.infrastructure.SessionRepository;
import com.nexora.auth.infrastructure.WebauthnChallengeRepository;
import com.nexora.auth.infrastructure.WebauthnCredentialRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.security.api.LoginEventRecorder;
import com.nexora.security.domain.LoginEventEntity;
import com.webauthn4j.WebAuthnManager;
import com.webauthn4j.converter.AttestedCredentialDataConverter;
import com.webauthn4j.converter.exception.DataConversionException;
import com.webauthn4j.converter.util.ObjectConverter;
import com.webauthn4j.credential.CredentialRecord;
import com.webauthn4j.credential.CredentialRecordImpl;
import com.webauthn4j.data.AuthenticationData;
import com.webauthn4j.data.AuthenticationParameters;
import com.webauthn4j.data.AuthenticatorTransport;
import com.webauthn4j.data.PublicKeyCredentialParameters;
import com.webauthn4j.data.PublicKeyCredentialType;
import com.webauthn4j.data.RegistrationData;
import com.webauthn4j.data.RegistrationParameters;
import com.webauthn4j.data.attestation.authenticator.AttestedCredentialData;
import com.webauthn4j.data.attestation.statement.COSEAlgorithmIdentifier;
import com.webauthn4j.data.client.Origin;
import com.webauthn4j.data.client.challenge.DefaultChallenge;
import com.webauthn4j.server.ServerProperty;
import com.webauthn4j.verifier.exception.MaliciousCounterValueException;
import com.webauthn4j.verifier.exception.VerificationException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * WebAuthn registration and assertion.
 *
 * <h2>Why this exists at all</h2>
 * {@link com.nexora.platform.security.Role#requiresWebauthn()} returns true for
 * {@code TRUST_SAFETY_ADMIN}, {@code ADMIN} and {@code SUPER_ADMIN}, and the authorization interceptor
 * refuses any request from those roles whose token's {@code amr} does not contain {@code webauthn}.
 * Until this class existed, nothing could put that value there — so the three most privileged roles in
 * the system could authenticate and then be refused on every single route. The control was not weak, it
 * was unsatisfiable, which is a different and worse failure: it reads as a working policy.
 *
 * <h2>Two things are load-bearing and easy to get wrong</h2>
 * <b>The expected challenge comes from our row, never from the request.</b> The client echoes the
 * challenge back inside {@code clientDataJSON} and the authenticator signs over it. If the server built
 * its {@code ServerProperty} from the challenge the client sent, the comparison would be the client's
 * value against itself and every replay would pass. So the challenge is looked up by its bytes, and the
 * <em>stored</em> bytes are what verification is given.
 *
 * <p><b>The challenge is spent before the signature is checked.</b> A nonce that survives a failed
 * attempt is not a nonce — it gives an attacker unlimited tries against one challenge. Consumption
 * therefore commits in its own transaction, the same shape as {@link AttemptLedger}, so the rejection
 * that follows cannot roll it back.
 *
 * <h2>What is deliberately not done</h2>
 * Attestation is not verified against a metadata service, and no authenticator allow-list is enforced.
 * {@code createNonStrictWebAuthnManager()} accepts self-attestation and {@code none}, which is right for
 * a platform that wants people to use the passkey already on their phone — a strict trust anchor list
 * would refuse most real authenticators and buy a guarantee (which vendor made the key) that Nexora has
 * no policy about. {@code aaguid} is recorded so that policy can be added later without a migration.
 */
@Service
public class WebauthnService {

    private static final Logger log = LoggerFactory.getLogger(WebauthnService.class);

    /** 32 bytes. Anything shorter is guessable across enough ceremonies; the spec's floor is 16. */
    private static final int CHALLENGE_BYTES = 32;

    /**
     * How long a ceremony may stay open, server-side.
     *
     * <p>Independent of the {@code timeout} we advertise to the browser. That one is advisory — a client
     * is free to ignore it — so the binding limit has to be ours.
     */
    private static final Duration CEREMONY_TTL = Duration.ofMinutes(5);

    /** At most this many keys per account, so a compromised session cannot enrol without bound. */
    private static final int MAX_CREDENTIALS_PER_USER = 10;

    /** The {@code residentKey} enrolment asks for. See {@link #beginRegistration}. */
    static final String RESIDENT_KEY = "preferred";

    /**
     * The algorithms offered, most preferred first.
     *
     * <p>ES256 first because every platform authenticator supports it and its signatures are small;
     * RS256 for older security keys; EdDSA last for the few that prefer it. The list is an
     * <em>offer</em>: the authenticator picks, and verification then follows whatever it picked, so
     * adding one here does not weaken the others.
     */
    private static final List<PublicKeyCredentialParameters> ALGORITHMS = List.of(
            new PublicKeyCredentialParameters(PublicKeyCredentialType.PUBLIC_KEY,
                    COSEAlgorithmIdentifier.ES256),
            new PublicKeyCredentialParameters(PublicKeyCredentialType.PUBLIC_KEY,
                    COSEAlgorithmIdentifier.RS256),
            new PublicKeyCredentialParameters(PublicKeyCredentialType.PUBLIC_KEY,
                    COSEAlgorithmIdentifier.EdDSA));

    private final WebauthnCredentialRepository credentials;
    private final WebauthnChallengeRepository challenges;
    private final MfaChallengeRepository mfaChallenges;
    private final SessionRepository sessions;
    private final AccountDirectory accounts;
    private final LoginService loginService;
    private final AttemptLedger attemptLedger;
    private final RateLimiter rateLimiter;
    private final LoginEventRecorder loginEvents;
    private final com.nexora.platform.event.DomainEventPublisher events;
    private final Clock clock;
    private final NexoraProperties.Webauthn config;

    private final WebAuthnManager manager;
    private final AttestedCredentialDataConverter credentialDataConverter;
    private final WebauthnCeremonyLedger ceremonyLedger;

    public WebauthnService(WebauthnCredentialRepository credentials,
                           WebauthnChallengeRepository challenges,
                           MfaChallengeRepository mfaChallenges,
                           SessionRepository sessions,
                           AccountDirectory accounts,
                           LoginService loginService,
                           AttemptLedger attemptLedger,
                           WebauthnCeremonyLedger ceremonyLedger,
                           RateLimiter rateLimiter,
                           LoginEventRecorder loginEvents,
                           com.nexora.platform.event.DomainEventPublisher events,
                           Clock clock,
                           NexoraProperties properties) {
        this.credentials = credentials;
        this.challenges = challenges;
        this.mfaChallenges = mfaChallenges;
        this.sessions = sessions;
        this.accounts = accounts;
        this.loginService = loginService;
        this.attemptLedger = attemptLedger;
        this.ceremonyLedger = ceremonyLedger;
        this.rateLimiter = rateLimiter;
        this.loginEvents = loginEvents;
        this.events = events;
        this.clock = clock;
        this.config = properties.webauthn();

        ObjectConverter objectConverter = new ObjectConverter();
        this.manager = WebAuthnManager.createNonStrictWebAuthnManager(objectConverter);
        this.credentialDataConverter = new AttestedCredentialDataConverter(objectConverter);
    }

    /** Whether a ceremony can run at all. Surfaced to clients so a passkey button is not shown when it cannot work. */
    public boolean isConfigured() {
        return config.configured();
    }

    // ------------------------------------------------------------------ registration

    /**
     * Starts enrolment and returns the options a browser passes to {@code navigator.credentials.create}.
     *
     * <p>{@code excludeCredentials} lists the keys already registered, which is what stops a user
     * enrolling the same authenticator twice and then wondering why they have two identical entries. It
     * is advisory to the client and not a security control: the unique constraint on
     * {@code credential_id} is.
     */
    @Transactional
    public RegistrationOptions beginRegistration(NexoraPrincipal actor) {
        requireConfigured();
        UUID userId = actor.userId();
        Instant now = clock.instant();

        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.userKey(userId));

        if (credentials.countByUser(userId) >= MAX_CREDENTIALS_PER_USER) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        AccountDirectory.Account account = accounts.findById(userId)
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));

        // Starting a new enrolment closes any earlier one, so a user who abandoned a ceremony and
        // started again cannot complete the stale one.
        challenges.supersedeForUser(userId, WebauthnChallengeEntity.Ceremony.REGISTRATION, now);

        byte[] challenge = Hashing.randomBytes(CHALLENGE_BYTES);
        challenges.save(new WebauthnChallengeEntity(
                Uuid7.generate(), userId, challenge,
                WebauthnChallengeEntity.Ceremony.REGISTRATION,
                null, null, now, now.plus(CEREMONY_TTL)));

        List<String> existing = credentials.findByUserIdOrderByCreatedAtAsc(userId).stream()
                .map(credential -> base64Url(credential.getCredentialId()))
                .toList();

        log.info("Started WebAuthn enrolment for {}", userId);

        return new RegistrationOptions(
                base64Url(challenge),
                config.rpId(),
                config.rpName(),
                // The user handle. The account's own UUID rather than a handle or an email, because a
                // user handle is stored on the authenticator and shown in the platform's passkey list:
                // putting an email address there would leak it to anyone with the unlocked device, and
                // a handle can be changed while the credential cannot.
                base64Url(uuidBytes(userId)),
                account.handle(),
                account.handle(),
                ALGORITHMS.stream().map(parameters -> parameters.getAlg().getValue()).toList(),
                config.timeout().toMillis(),
                existing,
                config.requireUserVerification() ? "required" : "preferred",
                // Preferred, not required: a discoverable credential is what passwordless sign-in needs, and
                // asking for one lets every authenticator that can store it do so. Required would refuse older
                // security keys outright, and those still work as a second factor after a password.
                RESIDENT_KEY);
    }

    /**
     * Completes enrolment.
     *
     * @param responseJson the browser's {@code PublicKeyCredential} serialised with {@code toJSON()}.
     *                     Passed through verbatim rather than destructured into fields, because the
     *                     library parses the canonical form and re-assembling it from parts is a way to
     *                     lose a value that is inside the signature
     */
    @Transactional
    public RegisteredCredential finishRegistration(NexoraPrincipal actor, String responseJson,
                                                   String label) {
        requireConfigured();
        Instant now = clock.instant();

        RegistrationData data;
        try {
            data = manager.parseRegistrationResponseJSON(responseJson);
        } catch (DataConversionException e) {
            // Malformed, not unauthorised. Nothing has been trusted at this point.
            log.debug("WebAuthn enrolment rejected for {}: unparseable response", actor.userId(), e);
            throw NexoraException.validation("response", "MALFORMED",
                    "That security key response could not be read.");
        }

        WebauthnChallengeEntity ceremony = claimCeremony(
                data.getCollectedClientData().getChallenge().getValue(),
                WebauthnChallengeEntity.Ceremony.REGISTRATION, now);

        if (!actor.userId().equals(ceremony.getUserId())) {
            // A ceremony started by one account being completed by another. Not reachable through the
            // UI; refused here because the challenge lookup is not scoped by user and this is the check
            // that makes that safe.
            log.warn("WebAuthn enrolment rejected: ceremony {} belongs to {}, presented by {}",
                    ceremony.getId(), ceremony.getUserId(), actor.userId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        try {
            manager.verify(data, new RegistrationParameters(
                    serverProperty(ceremony.getChallenge()),
                    ALGORITHMS,
                    config.requireUserVerification(),
                    true));
        } catch (VerificationException e) {
            log.info("WebAuthn enrolment failed verification for {}: {}",
                    actor.userId(), e.getClass().getSimpleName());
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        var attestationObject = data.getAttestationObject();
        if (attestationObject == null) {
            throw NexoraException.validation("response", "MALFORMED",
                    "That security key response could not be read.");
        }
        var authenticatorData = attestationObject.getAuthenticatorData();
        AttestedCredentialData attested = authenticatorData.getAttestedCredentialData();
        if (attested == null) {
            // A registration whose authenticator data carries no credential is not a registration. The
            // library's AT-flag check should already have refused it; this is the backstop that keeps
            // the NOT NULL columns below honest.
            throw NexoraException.validation("response", "MALFORMED",
                    "That security key did not return a credential.");
        }

        byte[] credentialId = attested.getCredentialId();

        if (credentials.findByCredentialId(credentialId).isPresent()) {
            // Already enrolled, here or on another account. Reported as a conflict either way and
            // deliberately without saying which: "this key belongs to a different account" would turn
            // enrolment into an oracle for linking a physical key to an account.
            log.info("WebAuthn enrolment refused for {}: credential already registered", actor.userId());
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        // The whole AttestedCredentialData is stored, not just the COSE key bytes. Verification of a
        // later assertion needs the key in exactly the structure the library produced, and round-tripping
        // it through the library's own converter is the only way to guarantee that. The credential id is
        // consequently held twice — once in its own indexed column for lookup, once inside this blob as
        // the authoritative copy — which is duplication with a purpose rather than an oversight.
        byte[] serialised = credentialDataConverter.convert(attested);

        WebauthnCredentialEntity entity = WebauthnCredentialEntity.register(
                Uuid7.generate(),
                actor.userId(),
                credentialId,
                serialised,
                authenticatorData.getSignCount(),
                data.getTransports() == null ? List.of() : data.getTransports().stream()
                        .map(AuthenticatorTransport::getValue)
                        .toList(),
                normaliseLabel(label),
                authenticatorData.isFlagBS(),
                attested.getAaguid() == null ? null : attested.getAaguid().getValue(),
                authenticatorData.isFlagUV(),
                attestationObject.getFormat(),
                authenticatorData.isFlagBE(),
                now);

        credentials.save(entity);

        // Enrolling a factor is itself proof of presence, so it opens the step-up window — same as
        // confirming TOTP. Without this, a user who enrols a passkey and immediately tries a sensitive
        // action is asked to prove themselves again with the factor they just proved.
        recordStrongFactor(actor, now);

        // Same alert as a TOTP enrolment, and the same kind rather than a passkey-specific one: what the owner
        // needs to recognise is "a way into my account was added", and which mechanism it was does not change
        // whether it was them.
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                actor.userId(), com.nexora.auth.api.SecurityEvents.Kind.SECOND_FACTOR_ADDED, now));

        log.info("Registered WebAuthn credential {} for {} (aaguid={}, uv={}, backedUp={})",
                entity.getId(), actor.userId(), entity.getAaguid(),
                entity.isUvCapable(), entity.isBackedUp());

        return new RegisteredCredential(entity.getId(), entity.getLabel(),
                entity.isBackedUp(), entity.isUvCapable(), entity.getCreatedAt());
    }

    // ------------------------------------------------------------------ assertion: login

    /**
     * Starts the passkey step of a login that has already passed the password step.
     *
     * <p>Keyed on the MFA ticket rather than on a user id the caller supplies. That is what stops this
     * endpoint being an enumeration oracle: without a ticket there is nothing to ask about, so nobody
     * can learn whether an account has a passkey by asking.
     */
    @Transactional
    public AssertionOptions beginLoginAssertion(String mfaTicket, ClientContext client) {
        requireConfigured();
        Instant now = clock.instant();

        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.ipKey(client.ipAddress()));

        MfaChallengeEntity ticket = mfaChallenges.findByTicketHash(Hashing.sha256(mfaTicket))
                .filter(candidate -> candidate.isOpen(now))
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));

        if (!client.matchesDevice(ticket.getDeviceIdHash())) {
            attemptLedger.burnMfaChallenge(ticket.getId());
            log.warn("WebAuthn assertion options refused: ticket {} presented from another device",
                    ticket.getId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        List<WebauthnCredentialEntity> enrolled =
                credentials.findByUserIdOrderByCreatedAtAsc(ticket.getUserId());
        if (enrolled.isEmpty()) {
            // The password step offered "webauthn" only when a credential existed, so reaching here
            // means the key was removed in between. Not an error the user can act on differently from
            // any other failed factor.
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        byte[] challenge = openAssertionCeremony(ticket.getUserId(), ticket.getId(),
                client.deviceIdHash(), now);

        return assertionOptions(challenge, enrolled);
    }

    /**
     * Completes the passkey step and opens the session.
     *
     * <p>The resulting {@code amr} is {@code {pwd, webauthn}}, which is what makes the three
     * WebAuthn-gated roles usable.
     */
    @Transactional
    public LoginOutcome.Authenticated completeLoginAssertion(String mfaTicket, String responseJson,
                                                             ClientContext client) {
        requireConfigured();
        Instant now = clock.instant();

        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.ipKey(client.ipAddress()));

        MfaChallengeEntity ticket = mfaChallenges.findByTicketHash(Hashing.sha256(mfaTicket))
                .filter(candidate -> candidate.isOpen(now))
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));

        if (!client.matchesDevice(ticket.getDeviceIdHash())) {
            attemptLedger.burnMfaChallenge(ticket.getId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        UUID userId = ticket.getUserId();
        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.userKey(userId));
        var lockedState = accounts.lockStateForSecurityChange(userId)
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        Instant verifiedNow = clock.instant();
        // Charged before the answer is known, in its own transaction, so a rejection cannot refund it.
        attemptLedger.chargeMfaAttempt(ticket.getId());

        Verified verified;
        try {
            verified = verifyAssertion(responseJson, userId, ticket.getId(), verifiedNow);
        } catch (NexoraException e) {
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    userId, LoginEventEntity.Outcome.FAILED_MFA, "WEBAUTHN_REJECTED", "webauthn",
                    client.ipAddress(), client.deviceIdHash(), client.platform(), client.appVersion()));
            throw e;
        }

        attemptLedger.consumeMfaChallenge(ticket.getId());

        AccountDirectory.Account account = loginService.accountById(userId)
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!lockedState.canAuthenticate()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }

        log.info("WebAuthn factor satisfied for {} with credential {}",
                userId, verified.credentialId());

        return loginService.completeLogin(LoginService.withLockedState(account, lockedState),
                LoginService.factors(ticket.getFirstFactor(), "webauthn"), client);
    }

    // ------------------------------------------------------------------ assertion: passwordless sign-in

    /**
     * Starts a passwordless sign-in with a discoverable credential — a passkey the authenticator can find on its own.
     *
     * <p>Nobody is identified yet, so the ceremony row has no user and {@code allowCredentials} is empty: the
     * authenticator offers whichever of its passkeys belong to this relying party, and the one the person picks
     * names the account. The answer is the same for every caller, because nothing in the request could make it
     * depend on an account.
     *
     * <p>The row is the server-side nonce. It is single-use, expires after {@link #CEREMONY_TTL}, and is bound to the
     * device that asked for it. A null user id is what marks it as a sign-in ceremony: a second-factor or step-up
     * ceremony always names its account, and {@link #completePasskeySignIn} refuses those.
     *
     * <p>User verification is required here whatever {@code nexora.webauthn.require-user-verification} says. The
     * passkey is the whole sign-in rather than a factor after a password, so it has to bring a factor of its own
     * (a biometric or a PIN) to stand in for the password it replaces.
     */
    @Transactional
    public AssertionOptions beginPasskeySignIn(ClientContext client) {
        requireConfigured();
        meterPasskeySignIn(client);
        Instant now = clock.instant();

        byte[] challenge = Hashing.randomBytes(CHALLENGE_BYTES);
        challenges.save(new WebauthnChallengeEntity(
                Uuid7.generate(), null, challenge,
                WebauthnChallengeEntity.Ceremony.ASSERTION,
                null, client.deviceIdHash(), now, now.plus(CEREMONY_TTL)));

        return new AssertionOptions(
                base64Url(challenge),
                config.rpId(),
                config.timeout().toMillis(),
                List.of(),
                "required");
    }

    /**
     * Completes a passwordless sign-in and opens the session through {@link LoginService#passkeySignIn}.
     *
     * <h2>One answer for every refusal</h2>
     * An unknown, spent, expired or foreign ceremony; a credential this deployment does not hold; a missing or
     * mismatched user handle; a signature that does not verify; a counter that went backwards — all
     * {@code 401 PASSKEY_NOT_ACCEPTED}, with the same body. Distinguishing "no such credential" from "wrong
     * signature" would make the route an oracle for which credential ids are registered.
     *
     * <p>What follows a <em>verified</em> signature may differ, exactly as it does after a correct password: a
     * restricted account gets {@code ACCOUNT_RESTRICTED} and a locked-out one {@code 429}. By then the caller has
     * proved they hold the key, so telling them is not a disclosure.
     *
     * <h2>Why failures are recorded as {@code FAILED_MFA}, not {@code FAILED_CREDENTIALS}</h2>
     * Only {@code FAILED_CREDENTIALS} counts towards the progressive lockout. A credential id is not a secret — it
     * travels in every assertion — so anybody who has seen one could submit garbage signatures against it; were
     * those password-class failures, a stranger could lock the owner out of their own password sign-in.
     */
    @Transactional
    public LoginOutcome completePasskeySignIn(String responseJson, ClientContext client) {
        requireConfigured();
        meterPasskeySignIn(client);
        Instant now = clock.instant();

        AuthenticationData data;
        try {
            data = manager.parseAuthenticationResponseJSON(responseJson);
        } catch (DataConversionException e) {
            log.debug("Passkey sign-in rejected: unparseable response", e);
            throw NexoraException.validation("response", "MALFORMED",
                    "That passkey response could not be read.");
        }

        WebauthnChallengeEntity ceremony = claimSignInCeremony(data, client, now);
        WebauthnCredentialEntity stored = resolveSignInCredential(data, client);
        UUID userId = stored.getUserId();
        long presentedSignCount = data.getAuthenticatorData() == null
                ? 0L
                : data.getAuthenticatorData().getSignCount();

        verifySignInSignature(data, ceremony, stored, presentedSignCount, client);

        AccountDirectory.Account account = loginService.accountById(userId)
                .orElseThrow(() -> {
                    // A credential whose account has gone: erasure removes both, so this is a race with a
                    // deletion. Nothing to sign in to, and nothing to say about it.
                    log.warn("Passkey sign-in refused: credential {} has no account", stored.getId());
                    return new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
                });

        if (!account.state().canAuthenticate()) {
            recordFailure(userId, LoginEventEntity.Outcome.FAILED_STATE, account.state().name(), client);
            log.info("Passkey sign-in refused for {}: state {}", userId, account.state());
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
        // The same lockout the password, texted-code and Google/Apple sign-ins honour, so a passkey is not the
        // one way round it while it is in force.
        if (loginService.lockedOut(userId)) {
            recordFailure(userId, LoginEventEntity.Outcome.FAILED_LOCKED, "LOCKOUT_THRESHOLD", client);
            throw NexoraException.rateLimited(LoginService.LOCKOUT_DURATION.toSeconds());
        }

        // The `discoverable` column is deliberately not touched here, although this assertion proves the key is
        // one. Registration fills it from the backup-eligible flag and toCredentialRecord hands it to the library
        // as `backupEligible`, which the library checks against every assertion's BE flag — so "correcting" it
        // for a hardware key with a resident credential would make that key fail its next verification.
        stored.recordVerifiedUse(presentedSignCount, now);
        credentials.save(stored);

        log.info("Passkey sign-in verified for {} with credential {}", userId, stored.getId());
        return loginService.passkeySignIn(account, client);
    }

    // ------------------------------------------------------------------ assertion: step-up

    /** Starts a step-up assertion for the signed-in account. */
    @Transactional
    public AssertionOptions beginStepUpAssertion(NexoraPrincipal actor) {
        requireConfigured();
        Instant now = clock.instant();

        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.userKey(actor.userId()));

        List<WebauthnCredentialEntity> enrolled =
                credentials.findByUserIdOrderByCreatedAtAsc(actor.userId());
        if (enrolled.isEmpty()) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }

        byte[] challenge = openAssertionCeremony(actor.userId(), null, null, now);
        return assertionOptions(challenge, enrolled);
    }

    /**
     * Completes a step-up assertion.
     *
     * <p>Adds {@code webauthn} to the session's {@code amr}, which is what lets an account that signed
     * in with a password and a TOTP code satisfy a WebAuthn-gated role without signing out — and, more
     * importantly, is how the very first passkey gets used by a role that requires one.
     */
    @Transactional
    public Instant completeStepUpAssertion(NexoraPrincipal actor, String responseJson) {
        requireConfigured();
        Instant now = clock.instant();

        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.userKey(actor.userId()));

        verifyAssertion(responseJson, actor.userId(), null, now);
        recordStrongFactor(actor, now);

        log.info("WebAuthn step-up recorded for session {}", actor.sessionId());
        return now;
    }

    // ------------------------------------------------------------------ management

    @Transactional(readOnly = true)
    public List<RegisteredCredential> list(NexoraPrincipal actor) {
        return credentials.findByUserIdOrderByCreatedAtAsc(actor.userId()).stream()
                .map(credential -> new RegisteredCredential(
                        credential.getId(), credential.getLabel(), credential.isBackedUp(),
                        credential.isUvCapable(), credential.getCreatedAt()))
                .toList();
    }

    /**
     * Removes a key.
     *
     * <p>Scoped to the caller's own credentials inside the query, so another account's credential id is
     * a {@code 404} rather than a {@code 403} — the id space is not probeable.
     *
     * <p>Deliberately does <b>not</b> refuse removal of the last key. A user whose only passkey is on a
     * lost phone must be able to delete it, and refusing would leave them permanently unable to tidy up
     * an entry for a device they no longer have. What that costs them is access to any WebAuthn-gated
     * role until they enrol another, which is the correct consequence and is visible on the same screen.
     */
    @Transactional
    public void remove(NexoraPrincipal actor, UUID credentialId) {
        WebauthnCredentialEntity credential = credentials.findById(credentialId)
                .filter(candidate -> candidate.getUserId().equals(actor.userId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        credentials.delete(credential);

        // The lookup above already threw for a credential that is absent or belongs to somebody else, so
        // reaching here means a real credential was destroyed and the alert is never spurious.
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                actor.userId(), com.nexora.auth.api.SecurityEvents.Kind.SECOND_FACTOR_REMOVED,
                clock.instant()));

        log.info("Removed WebAuthn credential {} for {}", credentialId, actor.userId());
    }

    /** Whether the account holds a key, which is what makes {@code webauthn} an offerable factor. */
    @Transactional(readOnly = true)
    public boolean hasCredential(UUID userId) {
        return credentials.hasCredential(userId);
    }

    // ------------------------------------------------------------------ internals

    private void requireConfigured() {
        if (!config.configured()) {
            // 501 rather than 500 or a silent failure: the capability is genuinely absent in this
            // deployment, and a client is told so by GET /auth/mfa so it can hide the button.
            throw new NexoraException(ErrorCode.NOT_IMPLEMENTED);
        }
    }

    // ------------------------------------------------------------------ internals: passwordless sign-in

    /**
     * Meters both sign-in routes, fail-closed, before anything is read or written.
     *
     * <p>Per address and device together ({@link RateLimitPolicy#PASSKEY_SIGN_IN}), and per address alone
     * ({@link RateLimitPolicy#PASSKEY_SIGN_IN_PER_IP}) because the device id is the client's to choose.
     */
    private void meterPasskeySignIn(ClientContext client) {
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.PASSKEY_SIGN_IN,
                        RateLimiter.ipKey(client.ipAddress()) + "|" + RateLimiter.deviceKey(client.deviceId())),
                RateLimiter.Bucket.of(RateLimitPolicy.PASSKEY_SIGN_IN_PER_IP,
                        RateLimiter.ipKey(client.ipAddress()))));
    }

    /**
     * Finds the sign-in ceremony the response answers and spends it.
     *
     * <p>Only a ceremony opened by {@link #beginPasskeySignIn} qualifies — an assertion with no account. A
     * second-factor or step-up ceremony names its account, and accepting one here would let the passkey half of a
     * password sign-in open a session without the password. Those are refused without being spent: they belong to
     * another flow, and spending them would let whoever knew a challenge cancel somebody else's sign-in.
     *
     * <p>A qualifying ceremony is spent before anything else is checked, device included, so a presented challenge
     * is gone whatever happens next.
     */
    private WebauthnChallengeEntity claimSignInCeremony(AuthenticationData data, ClientContext client,
                                                        Instant now) {
        byte[] presented = data.getCollectedClientData() == null
                || data.getCollectedClientData().getChallenge() == null
                ? null
                : data.getCollectedClientData().getChallenge().getValue();
        if (presented == null) {
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }

        WebauthnChallengeEntity ceremony = challenges.findByChallengeAndConsumedAtIsNull(presented)
                .orElseThrow(() -> {
                    // Unknown or already spent: one answer for both, as in claimCeremony.
                    log.debug("Passkey sign-in rejected: no open challenge");
                    return new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
                });

        if (ceremony.getCeremony() != WebauthnChallengeEntity.Ceremony.ASSERTION
                || ceremony.getUserId() != null) {
            log.warn("Passkey sign-in rejected: ceremony {} is a {} for an identified account, not a sign-in",
                    ceremony.getId(), ceremony.getCeremony());
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }

        if (!ceremony.isOpen(now)) {
            log.debug("Passkey sign-in rejected: ceremony {} expired", ceremony.getId());
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }

        if (!ceremonyLedger.spend(ceremony.getId(), now)) {
            log.warn("Passkey sign-in ceremony {} was consumed concurrently", ceremony.getId());
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }

        if (!client.matchesDevice(ceremony.getDeviceIdHash())) {
            // Started on one device and answered from another. Already spent above, so it cannot be retried from
            // the right one either — the same treatment a device-mismatched MFA ticket gets.
            log.warn("Passkey sign-in rejected: ceremony {} presented from another device", ceremony.getId());
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }
        return ceremony;
    }

    /**
     * Resolves the credential by the id the authenticator presented, and checks the user handle names its owner.
     *
     * <p>The user handle is what a discoverable credential carries for exactly this purpose (WebAuthn §7.2 step 6):
     * the account it was enrolled for. A credential found by id whose handle names somebody else — or that sends
     * none, which only a non-discoverable key would — is refused, so both halves have to agree on the account.
     */
    private WebauthnCredentialEntity resolveSignInCredential(AuthenticationData data, ClientContext client) {
        byte[] credentialId = data.getCredentialId();
        if (credentialId == null) {
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }

        Optional<WebauthnCredentialEntity> found = credentials.findByCredentialId(credentialId);
        if (found.isEmpty()) {
            // No account to attach the attempt to, as with an unknown email on the password route.
            recordFailure(null, LoginEventEntity.Outcome.FAILED_UNKNOWN_ACCOUNT, "UNKNOWN_CREDENTIAL", client);
            log.debug("Passkey sign-in rejected: unknown credential");
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }
        WebauthnCredentialEntity stored = found.get();

        byte[] userHandle = data.getUserHandle();
        if (userHandle == null || !java.security.MessageDigest.isEqual(userHandle, uuidBytes(stored.getUserId()))) {
            recordFailure(stored.getUserId(), LoginEventEntity.Outcome.FAILED_MFA, "WEBAUTHN_USER_HANDLE", client);
            log.warn("Passkey sign-in rejected: credential {} presented {} user handle",
                    stored.getId(), userHandle == null ? "no" : "a mismatched");
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }
        return stored;
    }

    /**
     * Verifies the signature, with user verification required, and refuses a counter that went backwards.
     *
     * <p>The library checks the signature before the counter, so {@link MaliciousCounterValueException} means a
     * genuinely signed assertion whose counter regressed — two authenticators answering for one credential. The
     * entity's own check after a successful verify is the same rule restated locally, so the invariant does not
     * rest on a library default.
     */
    private void verifySignInSignature(AuthenticationData data, WebauthnChallengeEntity ceremony,
                                       WebauthnCredentialEntity stored, long presentedSignCount,
                                       ClientContext client) {
        try {
            // The stored challenge, never the one in the request: see the class comment.
            manager.verify(data, new AuthenticationParameters(
                    serverProperty(ceremony.getChallenge()),
                    toCredentialRecord(stored),
                    null,
                    true,
                    true));
        } catch (MaliciousCounterValueException e) {
            refuseClone(stored, presentedSignCount, client);
        } catch (VerificationException e) {
            recordFailure(stored.getUserId(), LoginEventEntity.Outcome.FAILED_MFA, "WEBAUTHN_REJECTED", client);
            log.info("Passkey sign-in failed verification for {}: {}",
                    stored.getUserId(), e.getClass().getSimpleName());
            throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
        }
        if (stored.indicatesClone(presentedSignCount)) {
            refuseClone(stored, presentedSignCount, client);
        }
    }

    private void refuseClone(WebauthnCredentialEntity stored, long presentedSignCount, ClientContext client) {
        recordFailure(stored.getUserId(), LoginEventEntity.Outcome.FAILED_MFA, "WEBAUTHN_COUNTER_REGRESSION", client);
        log.error("Passkey sign-in refused for {}: sign counter went backwards ({} presented, {} stored) on "
                        + "credential {} — possible cloned authenticator",
                stored.getUserId(), presentedSignCount, stored.getSignCount(), stored.getId());
        throw new NexoraException(ErrorCode.PASSKEY_NOT_ACCEPTED);
    }

    private void recordFailure(UUID userId, LoginEventEntity.Outcome outcome, String reason, ClientContext client) {
        loginEvents.record(LoginEventRecorder.Attempt.failure(
                userId, outcome, reason, "webauthn",
                client.ipAddress(), client.deviceIdHash(), client.platform(), client.appVersion()));
    }

    private byte[] openAssertionCeremony(UUID userId, UUID mfaChallengeId, byte[] deviceIdHash,
                                         Instant now) {
        challenges.supersedeForUser(userId, WebauthnChallengeEntity.Ceremony.ASSERTION, now);

        byte[] challenge = Hashing.randomBytes(CHALLENGE_BYTES);
        challenges.save(new WebauthnChallengeEntity(
                Uuid7.generate(), userId, challenge,
                WebauthnChallengeEntity.Ceremony.ASSERTION,
                mfaChallengeId, deviceIdHash, now, now.plus(CEREMONY_TTL)));
        return challenge;
    }

    private AssertionOptions assertionOptions(byte[] challenge,
                                              List<WebauthnCredentialEntity> enrolled) {
        List<AllowedCredential> allowed = enrolled.stream()
                .map(credential -> new AllowedCredential(
                        base64Url(credential.getCredentialId()), credential.getTransports()))
                .toList();

        return new AssertionOptions(
                base64Url(challenge),
                config.rpId(),
                config.timeout().toMillis(),
                allowed,
                config.requireUserVerification() ? "required" : "preferred");
    }

    /**
     * Finds an open ceremony and spends it.
     *
     * <p>The spend commits separately from this transaction, so every path out of here — including the
     * verification failure that follows — leaves the challenge used. See the class comment.
     */
    private WebauthnChallengeEntity claimCeremony(byte[] presentedChallenge,
                                                  WebauthnChallengeEntity.Ceremony expected,
                                                  Instant now) {
        WebauthnChallengeEntity ceremony = challenges
                .findByChallengeAndConsumedAtIsNull(presentedChallenge)
                .orElseThrow(() -> {
                    // Unknown or already spent. One code for both: distinguishing them tells an
                    // attacker whether a replayed challenge was ever real.
                    log.debug("WebAuthn ceremony rejected: no open challenge");
                    return new NexoraException(ErrorCode.SESSION_REVOKED);
                });

        if (ceremony.getCeremony() != expected) {
            // A registration response presented to the assertion endpoint, or the reverse. Both would
            // otherwise be verified against parameters chosen for the other ceremony.
            log.warn("WebAuthn ceremony {} is {} but was presented as {}",
                    ceremony.getId(), ceremony.getCeremony(), expected);
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        if (!ceremony.isOpen(now)) {
            throw new NexoraException(ErrorCode.OTP_EXPIRED);
        }

        // Through the ledger, in its own transaction: marking it consumed in this one would be rolled back by
        // the verification failure that may follow, leaving the challenge live for another attempt.
        if (!ceremonyLedger.spend(ceremony.getId(), now)) {
            // Lost a race with a concurrent completion of the same ceremony. Refused rather than
            // allowed through, because exactly one of the two may win.
            log.warn("WebAuthn ceremony {} was consumed concurrently", ceremony.getId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        return ceremony;
    }

    /**
     * Verifies an assertion against a stored credential.
     *
     * @param expectedUserId the account the ceremony was opened for. Re-checked against the credential's
     *                       owner, so a valid assertion from account A's key cannot satisfy a factor
     *                       step for account B
     */
    private Verified verifyAssertion(String responseJson, UUID expectedUserId,
                                     UUID expectedMfaChallengeId, Instant now) {
        AuthenticationData data;
        try {
            data = manager.parseAuthenticationResponseJSON(responseJson);
        } catch (DataConversionException e) {
            log.debug("WebAuthn assertion rejected: unparseable response", e);
            throw NexoraException.validation("response", "MALFORMED",
                    "That security key response could not be read.");
        }

        WebauthnChallengeEntity ceremony = claimCeremony(
                data.getCollectedClientData().getChallenge().getValue(),
                WebauthnChallengeEntity.Ceremony.ASSERTION, now);

        if (expectedUserId != null && !expectedUserId.equals(ceremony.getUserId())) {
            log.warn("WebAuthn assertion rejected: ceremony {} belongs to {}, expected {}",
                    ceremony.getId(), ceremony.getUserId(), expectedUserId);
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        // Binds the assertion to the login that started it. Without this, a challenge issued for one
        // half-finished sign-in could be redeemed to finish a different one.
        if (expectedMfaChallengeId != null
                && !expectedMfaChallengeId.equals(ceremony.getMfaChallengeId())) {
            log.warn("WebAuthn assertion rejected: ceremony {} is bound to a different login",
                    ceremony.getId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        byte[] credentialIdBytes = data.getCredentialId();
        if (credentialIdBytes == null) {
            throw NexoraException.validation("response", "MALFORMED",
                    "That security key response could not be read.");
        }

        WebauthnCredentialEntity stored = credentials.findByCredentialId(credentialIdBytes)
                .orElseThrow(() -> {
                    log.debug("WebAuthn assertion rejected: unknown credential");
                    return new NexoraException(ErrorCode.OTP_INVALID);
                });

        if (!stored.getUserId().equals(ceremony.getUserId())) {
            // A genuine key, genuinely signing our challenge, belonging to somebody else. The library
            // cannot catch this: the signature is valid. Only this comparison makes an assertion prove
            // something about the account being authenticated rather than merely about some account.
            log.warn("WebAuthn assertion rejected: credential {} belongs to {}, ceremony to {}",
                    stored.getId(), stored.getUserId(), ceremony.getUserId());
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        long presentedSignCount = data.getAuthenticatorData() == null
                ? 0L
                : data.getAuthenticatorData().getSignCount();

        if (stored.indicatesClone(presentedSignCount)) {
            // The counter went backwards, which means two authenticators are answering for one
            // credential. Refused, and recorded loudly: this is the one thing the counter exists for.
            log.error("WebAuthn assertion refused for {}: sign counter went backwards "
                            + "({} presented, {} stored) on credential {} — possible cloned authenticator",
                    stored.getUserId(), presentedSignCount, stored.getSignCount(), stored.getId());
            stored.recordAttempt(now);
            credentials.save(stored);
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        try {
            manager.verify(data, new AuthenticationParameters(
                    serverProperty(ceremony.getChallenge()),
                    toCredentialRecord(stored),
                    // The allow-list is left null rather than restated. It was already published in the
                    // options and the credential has just been resolved and ownership-checked above;
                    // passing it again would only add a second place for the two lists to disagree.
                    null,
                    config.requireUserVerification(),
                    true));
        } catch (VerificationException e) {
            log.info("WebAuthn assertion failed verification for {}: {}",
                    stored.getUserId(), e.getClass().getSimpleName());
            stored.recordAttempt(now);
            credentials.save(stored);
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        stored.recordVerifiedUse(presentedSignCount, now);
        credentials.save(stored);

        return new Verified(stored.getId(), stored.getUserId());
    }

    /**
     * Rebuilds the library's view of a stored credential.
     *
     * <p>Only the fields an assertion actually verifies are populated. Attestation, client data and
     * extensions are left null on purpose: they describe the <em>registration</em>, which was verified
     * when it happened and is not re-verified here. Persisting them so they could be passed back would
     * mean storing a browser's view of a past ceremony and inviting a future reader to think it had been
     * checked again.
     */
    private CredentialRecord toCredentialRecord(WebauthnCredentialEntity stored) {
        AttestedCredentialData attested = credentialDataConverter.convert(stored.getPublicKey());

        return new CredentialRecordImpl(
                null,
                stored.isUvCapable(),
                stored.isDiscoverable(),
                stored.isBackedUp(),
                stored.getSignCount(),
                attested,
                null,
                null,
                null,
                stored.getTransports().stream()
                        .map(AuthenticatorTransport::create)
                        .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new)));
    }

    /**
     * The expectations verification is measured against.
     *
     * <p>Built from {@code ceremonyChallenge} — our stored bytes — and never from anything in the
     * request. See the class comment for why that distinction is the whole security property.
     */
    private ServerProperty serverProperty(byte[] ceremonyChallenge) {
        Set<Origin> origins = new LinkedHashSet<>();
        for (String origin : config.origins()) {
            String trimmed = origin.strip();
            if (!trimmed.isEmpty()) {
                origins.add(new Origin(trimmed));
            }
        }
        if (origins.isEmpty()) {
            // configured() already guarantees a non-empty list, so this is unreachable — and it throws
            // rather than falling back to a permissive default, because an empty origin set in
            // webauthn4j is not "no restriction" in any version we want to depend on.
            throw new IllegalStateException("WebAuthn origins are not configured.");
        }

        // The builder rather than the constructor: the (Set, String, Challenge) constructor is
        // deprecated in 0.31, and this codebase fails the build on a compiler warning, which is the
        // mechanism that stops a deprecation becoming permanent.
        //
        // topOrigin is deliberately left unset. It only applies to a ceremony run inside a cross-origin
        // iframe, which Nexora never does; `anyTopOrigin()` would accept one framed by any site at all
        // and is exactly the setting that turns WebAuthn's anti-phishing property off.
        return ServerProperty.builder()
                .origins(origins)
                .rpId(config.rpId())
                .challenge(new DefaultChallenge(ceremonyChallenge))
                .build();
    }

    /** Marks the session as having satisfied a hardware factor. */
    private void recordStrongFactor(NexoraPrincipal actor, Instant now) {
        sessions.findLive(actor.sessionId(), actor.userId()).ifPresent(session -> {
            session.recordStepUp(now);
            session.addAuthMethod("webauthn", now);
            sessions.save(session);
        });
    }

    private static String normaliseLabel(String label) {
        if (label == null) {
            return null;
        }
        String trimmed = label.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        return trimmed.length() > 120 ? trimmed.substring(0, 120) : trimmed;
    }

    private static byte[] uuidBytes(UUID value) {
        byte[] bytes = new byte[16];
        long most = value.getMostSignificantBits();
        long least = value.getLeastSignificantBits();
        for (int i = 0; i < 8; i++) {
            bytes[i] = (byte) (most >>> (8 * (7 - i)));
            bytes[8 + i] = (byte) (least >>> (8 * (7 - i)));
        }
        return bytes;
    }

    /** WebAuthn JSON is base64url without padding, everywhere, in both directions. */
    private static String base64Url(byte[] value) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }

    // ------------------------------------------------------------------ types

    private record Verified(UUID credentialId, UUID userId) {
    }

    /**
     * What a browser needs for {@code navigator.credentials.create}.
     *
     * <p>Field names match the WebAuthn JSON shape so a client can hand them almost straight to the API,
     * with only base64url decoding in between. Deliberately <em>not</em> the library's own options type:
     * that would put a dependency's serialisation on our wire contract, and the generated TypeScript
     * clients would then change whenever it did.
     *
     * @param algorithms COSE identifiers, in preference order
     * @param excludeCredentials credentials already enrolled, so the client can avoid a duplicate
     */
    public record RegistrationOptions(
            String challenge,
            String rpId,
            String rpName,
            String userHandle,
            String userName,
            String userDisplayName,
            List<Long> algorithms,
            long timeoutMs,
            List<String> excludeCredentials,
            String userVerification,
            /*
             * The authenticatorSelection.residentKey to request, always "preferred": a discoverable credential is
             * what passwordless sign-in uses, and a key that cannot store one still enrols as a second factor.
             * Added last, so clients that ignore it see the shape they saw before.
             */
            String residentKey
    ) {
    }

    /**
     * What a browser needs for {@code navigator.credentials.get}.
     *
     * <p>{@code allowCredentials} is empty for a passwordless sign-in ({@link #beginPasskeySignIn}), which is what
     * lets the authenticator offer its own passkeys instead of being told which to use.
     */
    public record AssertionOptions(
            String challenge,
            String rpId,
            long timeoutMs,
            List<AllowedCredential> allowCredentials,
            String userVerification
    ) {
    }

    public record AllowedCredential(String id, List<String> transports) {
    }

    /**
     * A registered key as its owner sees it.
     *
     * <p>Carries no credential id and no key material — only what a person needs to recognise which
     * device this is and decide whether to remove it.
     *
     * @param backedUp true for a synced passkey, which is the difference between "losing this device
     *                 loses the key" and "it is in your cloud keychain". Worth showing, because it
     *                 changes what a user should do about a lost phone
     */
    public record RegisteredCredential(
            UUID id,
            String label,
            boolean backedUp,
            boolean userVerificationCapable,
            Instant createdAt
    ) {
    }
}
