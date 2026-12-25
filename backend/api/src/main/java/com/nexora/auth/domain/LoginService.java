package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.CredentialRepository;
import com.nexora.auth.infrastructure.MfaChallengeRepository;
import com.nexora.auth.infrastructure.RecoveryCodeRepository;
import com.nexora.auth.infrastructure.TotpRepository;
import com.nexora.auth.infrastructure.WebauthnCredentialRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.security.api.LoginEventRecorder;
import com.nexora.security.domain.LoginEventEntity;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Password authentication.
 *
 * <h2>Every failure looks the same</h2>
 * Unknown account, wrong password, and an account with no credential row all return
 * {@code INVALID_CREDENTIALS} — and all three spend the same CPU, because
 * {@link PasswordHasher#burnComparableTime()} runs a real Argon2 verification on the paths that would
 * otherwise return in microseconds. A uniform error body with a 100× timing difference is not uniform
 * ({@code THREAT_MODEL.md} T-16).
 *
 * <h2>Two limiters, and both fail closed</h2>
 * Per-account and per-IP. Per-account alone is defeated by spreading across accounts; per-IP alone is
 * defeated by a proxy pool. On a Redis failure both deny: a brief inability to sign in is a much smaller
 * problem than unmetered credential stuffing, and this is the specific case {@code adr/0003} names as
 * fail-closed.
 *
 * <h2>Progressive lockout is measured from the last success</h2>
 * Consecutive failures since the account's most recent successful sign-in, not failures in a rolling
 * window. A window resets on a timer, which an attacker simply waits out; counting from the last success
 * means the counter resets when the real owner gets in, which is the event that should reset it.
 *
 * <h2>State handling</h2>
 * {@code PENDING_VERIFICATION} <b>can</b> sign in — an unverified account can read and finish verifying,
 * it just cannot write. {@code SUSPENDED} can sign in too, deliberately, because otherwise the appeal and
 * data-export rights are theoretical ({@code MODERATION_SYSTEM.md} §7). {@code BANNED} and
 * {@code DELETED} cannot.
 */
@Service
public class LoginService {

    private static final Logger log = LoggerFactory.getLogger(LoginService.class);

    /** Consecutive failures after which the account is locked for the limiter window. */
    private static final long LOCKOUT_THRESHOLD = 10;
    static final Duration LOCKOUT_DURATION = Duration.ofMinutes(15);
    private static final Duration MFA_TICKET_TTL = Duration.ofMinutes(5);

    private final AccountDirectory accounts;
    private final CredentialRepository credentials;
    private final PasswordHasher passwordHasher;
    private final TotpRepository totp;
    private final RecoveryCodeRepository recoveryCodes;
    /**
     * Read directly rather than through {@code WebauthnService}.
     *
     * <p>{@code WebauthnService} needs {@link #completeLogin} to open a session after an assertion, so
     * depending on it from here would close a bean cycle. Only one question is asked of it — "does this
     * account hold a key" — which is a repository question, so the repository is the right collaborator.
     */
    private final WebauthnCredentialRepository webauthnCredentials;
    private final MfaChallengeRepository mfaChallenges;
    private final TokenIssuer tokenIssuer;
    private final RateLimiter rateLimiter;
    private final LoginEventRecorder loginEvents;
    private final AuthMailer mailer;
    private final com.nexora.platform.event.DomainEventPublisher events;
    private final Clock clock;

    private final DeviceChallengeIssuer deviceChallenges;

    public LoginService(AccountDirectory accounts,
                        CredentialRepository credentials,
                        PasswordHasher passwordHasher,
                        TotpRepository totp,
                        RecoveryCodeRepository recoveryCodes,
                        WebauthnCredentialRepository webauthnCredentials,
                        MfaChallengeRepository mfaChallenges,
                        TokenIssuer tokenIssuer,
                        RateLimiter rateLimiter,
                        LoginEventRecorder loginEvents,
                        AuthMailer mailer,
                        com.nexora.platform.event.DomainEventPublisher events,
                        Clock clock,
                        DeviceChallengeIssuer deviceChallenges) {
        this.deviceChallenges = deviceChallenges;
        this.accounts = accounts;
        this.credentials = credentials;
        this.passwordHasher = passwordHasher;
        this.totp = totp;
        this.recoveryCodes = recoveryCodes;
        this.webauthnCredentials = webauthnCredentials;
        this.mfaChallenges = mfaChallenges;
        this.tokenIssuer = tokenIssuer;
        this.rateLimiter = rateLimiter;
        this.loginEvents = loginEvents;
        this.mailer = mailer;
        this.events = events;
        this.clock = clock;
    }

    /**
     * Authenticates an email address or handle plus a password.
     *
     * @throws NexoraException {@code INVALID_CREDENTIALS}, {@code RATE_LIMITED} or
     *         {@code ACCOUNT_RESTRICTED}
     */
    @Transactional
    public LoginOutcome login(String identifier, String password, ClientContext client) {
        Instant now = clock.instant();
        String normalisedIdentifier = identifier == null ? "" : identifier.strip().toLowerCase(
                java.util.Locale.ROOT);

        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.LOGIN_PER_ACCOUNT,
                        RateLimiter.accountKey(normalisedIdentifier)),
                RateLimiter.Bucket.of(RateLimitPolicy.LOGIN_PER_IP,
                        RateLimiter.ipKey(client.ipAddress()))));

        Optional<AccountDirectory.Account> maybeAccount = resolve(normalisedIdentifier);

        if (maybeAccount.isEmpty()) {
            // Spend the same CPU as a real verification, then give the same answer.
            passwordHasher.burnComparableTime();
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    null, LoginEventEntity.Outcome.FAILED_UNKNOWN_ACCOUNT, "NO_SUCH_ACCOUNT", "pwd",
                    client.ipAddress(), client.deviceIdHash(), client.platform(), client.appVersion()));
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }

        UUID owner = maybeAccount.get().userId();
        // Serialize password verification and session/ticket issuance with password/reset/contact
        // changes, then re-resolve the identifier: an old address or old credential cannot start
        // a new session after the corresponding change commits.
        var lockedState = accounts.lockStateForSecurityChange(owner);
        Optional<AccountDirectory.Account> current = resolve(normalisedIdentifier)
                .filter(found -> found.userId().equals(owner));
        if (lockedState.isEmpty() || current.isEmpty()) {
            passwordHasher.burnComparableTime();
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    null, LoginEventEntity.Outcome.FAILED_UNKNOWN_ACCOUNT, "NO_SUCH_ACCOUNT", "pwd",
                    client.ipAddress(), client.deviceIdHash(), client.platform(), client.appVersion()));
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }
        AccountDirectory.Account account = withLockedState(current.get(), lockedState.get());
        now = clock.instant();

        if (loginEvents.consecutiveFailures(account.userId()) >= LOCKOUT_THRESHOLD) {
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    account.userId(), LoginEventEntity.Outcome.FAILED_LOCKED, "LOCKOUT_THRESHOLD",
                    "pwd", client.ipAddress(), client.deviceIdHash(), client.platform(),
                    client.appVersion()));
            log.info("Login refused for {}: lockout threshold reached", account.userId());
            throw NexoraException.rateLimited(LOCKOUT_DURATION.toSeconds());
        }

        Optional<CredentialEntity> maybeCredential = credentials.findById(account.userId());
        if (maybeCredential.isEmpty()) {
            // An OAuth-only account, or a data problem. Either way there is no password to check.
            passwordHasher.burnComparableTime();
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    account.userId(), LoginEventEntity.Outcome.FAILED_CREDENTIALS, "NO_CREDENTIAL",
                    "pwd", client.ipAddress(), client.deviceIdHash(), client.platform(),
                    client.appVersion()));
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }

        CredentialEntity credential = maybeCredential.get();

        if (!passwordHasher.matches(password, credential.getPasswordHash())) {
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    account.userId(), LoginEventEntity.Outcome.FAILED_CREDENTIALS, "BAD_PASSWORD",
                    "pwd", client.ipAddress(), client.deviceIdHash(), client.platform(),
                    client.appVersion()));
            throw new NexoraException(ErrorCode.INVALID_CREDENTIALS);
        }

        // The password was right. State comes next, so an attacker learns nothing about state from a
        // wrong password.
        if (!account.state().canAuthenticate()) {
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    account.userId(), LoginEventEntity.Outcome.FAILED_STATE, account.state().name(),
                    "pwd", client.ipAddress(), client.deviceIdHash(), client.platform(),
                    client.appVersion()));
            log.info("Login refused for {}: state {}", account.userId(), account.state());
            // A banned account is told that the account is unavailable rather than that the password
            // was wrong. A dedicated code plus a deep link to the appeal form is a follow-up in the
            // moderation module; it is not implemented here and is not pretended to be.
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }

        // Cost parameters have risen since this hash was made. This is the only moment the plaintext
        // exists, so it is the only moment a rehash is possible.
        if (passwordHasher.needsRehash(credential)) {
            credential.replaceHash(passwordHasher.hash(password), passwordHasher.currentParams(), now);
            credentials.save(credential);
            log.debug("Rehashed the credential for {} at the current cost parameters", account.userId());
        }

        return firstFactorPassed(account, "pwd", client);
    }

    /**
     * The first factor is satisfied; ask for the second if the account has one, otherwise open the session.
     *
     * <p>Shared by the password and phone-code paths so an account with TOTP or a passkey is asked for it however
     * it started signing in. A texted code is possession of a SIM, which is exactly what a SIM swap transfers — it
     * must never stand in for a second factor the owner deliberately enrolled.
     *
     * @param firstFactor {@code pwd} or {@code sms}, carried through the MFA ticket into the session's AMR
     */
    LoginOutcome firstFactorPassed(AccountDirectory.Account account, String firstFactor, ClientContext client) {
        Set<String> availableFactors = availableSecondFactors(account.userId());
        if (!availableFactors.isEmpty()) {
            return beginMfa(account.userId(), firstFactor, availableFactors, client, clock.instant());
        }
        // No second factor: an unrecognised device may still need confirming through the account's verified
        // contact before a session opens. See DeviceChallengeIssuer for the policy.
        Optional<LoginOutcome.DeviceVerificationRequired> challenge =
                deviceChallenges.challengeIfNeeded(account, firstFactor, false, client);
        if (challenge.isPresent()) {
            return challenge.get();
        }
        return completeLogin(account, Set.of(firstFactor), client);
    }

    /**
     * The factors a two-step sign-in used, first factor first.
     *
     * <p>Ordered on purpose. {@code Set.of} iterates in an order randomised per JVM start, so the session's
     * {@code auth_methods} and the token's {@code amr} came out as {@code sms,otp} on one boot and
     * {@code otp,sms} on the next — equal as sets, but unstable for anything that logs or compares them.
     */
    static java.util.SequencedSet<String> factors(String first, String second) {
        java.util.LinkedHashSet<String> factors = new java.util.LinkedHashSet<>();
        factors.add(first);
        factors.add(second);
        return factors;
    }

    /**
     * A passwordless passkey sign-in has verified: open the session through the same path as every other sign-in.
     *
     * <p>{@code amr} is {@code ["webauthn"]} alone. The ceremony demanded user verification, so the authenticator
     * checked a biometric or PIN before it signed: possession and a second factor in one gesture. The existing
     * policy already treats {@code webauthn} in the {@code amr} as a satisfied second factor
     * ({@code NexoraPrincipal.mfaSatisfied()}) and as the hardware factor {@code Role.requiresWebauthn()} asks for
     * ({@code webauthnSatisfied()}); nothing about that policy is changed here, it is followed.
     *
     * <p>New-device verification is consulted rather than skipped, so a future change to that policy reaches this
     * path too. Today it answers "no challenge" for any first factor but a password — see
     * {@link DeviceChallengeIssuer} — because the passkey is itself the stronger check. The new-device alert, the
     * login-history row and the suspicious-login detector all run in {@link #completeLogin}, exactly as for a
     * password.
     */
    LoginOutcome passkeySignIn(AccountDirectory.Account account, ClientContext client) {
        Optional<LoginOutcome.DeviceVerificationRequired> challenge =
                deviceChallenges.challengeIfNeeded(account, "webauthn", true, client);
        if (challenge.isPresent()) {
            return challenge.get();
        }
        return completeLogin(account, Set.of("webauthn"), client);
    }

    /** Whether the login lockout applies to this account right now. */
    boolean lockedOut(UUID userId) {
        return loginEvents.consecutiveFailures(userId) >= LOCKOUT_THRESHOLD;
    }

    /** Whether the account has a second factor it can produce. Sensitive changes then require a step-up. */
    boolean hasSecondFactor(UUID userId) {
        return !availableSecondFactors(userId).isEmpty();
    }

    /**
     * Opens the session once every factor has been satisfied.
     *
     * <p>Shared by the password-only path and the MFA completion path so that session creation, the
     * success event and the new-device alert cannot drift between them.
     */
    LoginOutcome.Authenticated completeLogin(AccountDirectory.Account account,
                                             Set<String> authMethods,
                                             ClientContext client) {
        boolean reactivated = reactivateIfDeactivated(account);

        IssuedSession session = tokenIssuer.openSession(account.userId(), authMethods, client);

        LoginEventRecorder.RecordedAttempt recorded = loginEvents.record(
                LoginEventRecorder.Attempt.success(
                        account.userId(),
                        authMethods.contains("webauthn") ? "webauthn"
                                : authMethods.contains("otp") ? "otp"
                                : authMethods.contains("sms") ? "sms"
                                : authMethods.contains("oauth") ? "oauth" : "pwd",
                        client.ipAddress(), client.approximateCity(), client.deviceIdHash(),
                        client.platform(), client.appVersion(), session.sessionId()));

        if (recorded.newDevice()) {
            accounts.primaryEmailAddress(account.userId()).ifPresent(address ->
                    mailer.sendNewDeviceAlert(address, client, account.locale()));

            // The in-app alert as well as the email, not instead of it. They fail differently and reach
            // different people: the email reaches somebody who has lost the session, and the in-app alert
            // reaches somebody who never reads that mailbox — which is most people. Neither is a duplicate of
            // the other, and an attacker who has the mailbox suppresses only one of them.
            //
            // The event carries no device details. `client` holds an IP, a platform string and a device hash,
            // and a notification row outlives the session, is readable by anything holding the recipient's
            // token and lands in their data export. The email is the right place for "a Pixel in Bengaluru";
            // the notification says a new device and routes to the sessions screen, which is the control that
            // actually does something about it.
            events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                    account.userId(),
                    com.nexora.auth.api.SecurityEvents.Kind.NEW_DEVICE_SIGN_IN,
                    clock.instant()));
        }

        log.info("Signed in {} (amr={}, newDevice={}, reactivated={})",
                account.userId(), authMethods, recorded.newDevice(), reactivated);
        return new LoginOutcome.Authenticated(session, recorded.newDevice(), reactivated);
    }

    /**
     * Brings a deactivated account back, because signing in is how reactivation works.
     *
     * <p>There is no reactivation endpoint, deliberately. A deactivated account is hidden from the product, so
     * any screen offering a button is a screen the person can only reach by signing in — at which point the
     * button is a second step that exists to be clicked. Authenticating correctly already proves everything
     * reactivation could ask for.
     *
     * <p>Done here rather than in {@link #login} so that it happens only once every factor has been satisfied.
     * Reactivating after the password step alone would let somebody holding a stolen password un-hide an account
     * without ever completing the login.
     *
     * <h2>A pending deletion is deliberately <em>not</em> cancelled here</h2>
     * {@code DELETION_PENDING} is left exactly as it is. Signing in during the grace period does not call the
     * deletion off, because that request was made deliberately and confirmed with a password, and somebody may
     * be signing in precisely to retrieve something before it takes effect. Silently reversing it would be the
     * platform overriding an explicit instruction and — worse — doing so in a way the person might not notice
     * until they discovered the account still existed.
     *
     * <p>So the account signs in read-only, {@code GET /api/v1/users/me/data-requests} tells the client the
     * deletion date, and cancelling is an explicit {@code DELETE} the person chooses to make.
     *
     * <p>Never throws. This runs inside a login that has already succeeded, and an account that authenticated
     * correctly must not be refused entry because a reactivation write failed. A failure leaves the account
     * {@code DEACTIVATED}, which every subsequent request will treat correctly.
     *
     * @return whether the account was brought back, so the response can say so
     */
    private boolean reactivateIfDeactivated(AccountDirectory.Account account) {
        if (account.state() != NexoraPrincipal.AccountState.DEACTIVATED) {
            return false;
        }
        try {
            accounts.transitionState(account.userId(), NexoraPrincipal.AccountState.ACTIVE,
                    "reactivated on sign-in", clock.instant());
            log.info("Account {} reactivated on sign-in", account.userId());
            return true;
        } catch (RuntimeException e) {
            log.error("Could not reactivate {} on sign-in; the account stays deactivated",
                    account.userId(), e);
            return false;
        }
    }

    /** Resolves the account from an email address or a handle. */
    private Optional<AccountDirectory.Account> resolve(String identifier) {
        if (identifier.isEmpty()) {
            return Optional.empty();
        }
        if (identifier.indexOf('@') > 0) {
            return accounts.findByVerifiedEmail(identifier);
        }
        return accounts.findByHandle(identifier);
    }

    /**
     * Which second factors this account can actually produce.
     *
     * <p>Only <em>confirmed</em> TOTP counts. An abandoned enrolment must not make login demand a code
     * the user has no way to generate — that is a self-inflicted lockout, and it is the most common way
     * MFA goes wrong.
     */
    private Set<String> availableSecondFactors(UUID userId) {
        java.util.Set<String> factors = new java.util.LinkedHashSet<>();

        // WebAuthn first, because a client renders these in order and a passkey is both stronger and
        // less work for the user than copying a six-digit code.
        if (webauthnCredentials.hasCredential(userId)) {
            factors.add("webauthn");
        }
        if (totp.hasConfirmedTotp(userId)) {
            factors.add("totp");
        }
        if (!factors.isEmpty() && recoveryCodes.countUnused(userId) > 0) {
            // Only offered alongside a real factor. Recovery codes are a fallback, not a factor.
            //
            // Note this is reachable with `webauthn` present and `totp` absent, which is correct: the
            // codes were issued when TOTP was enrolled and survive its removal, so they remain a real
            // way in. What must never happen is recovery codes standing alone, and the emptiness check
            // above is what prevents that.
            factors.add("recovery-code");
        }
        return Set.copyOf(factors);
    }

    private LoginOutcome.MfaRequired beginMfa(UUID userId, String firstFactor, Set<String> factors,
                                             ClientContext client, Instant now) {
        // Only the newest ticket is redeemable, so restarting a login invalidates the previous
        // attempt rather than accumulating live tickets.
        mfaChallenges.supersedeForUser(userId, now);

        String ticket = Hashing.randomToken();
        Instant expiresAt = now.plus(MFA_TICKET_TTL);

        mfaChallenges.save(new MfaChallengeEntity(
                Uuid7.generate(), userId, Hashing.sha256(ticket), firstFactor, client, now, expiresAt));

        log.debug("Password step passed for {}; awaiting {}", userId, factors);
        return new LoginOutcome.MfaRequired(ticket, factors, expiresAt);
    }

    /** Exposed for the MFA completion path, which needs the account after redeeming a ticket. */
    Optional<AccountDirectory.Account> accountById(UUID userId) {
        return accounts.findById(userId);
    }

    /** The row lock's scalar state is authoritative even if an earlier lookup loaded an old entity. */
    static AccountDirectory.Account withLockedState(AccountDirectory.Account account, NexoraPrincipal.AccountState state) {
        if (account.state() == state) return account;
        return new AccountDirectory.Account(account.userId(), account.handle(), account.displayName(), state,
                account.ageBand(), account.locale(), account.timezone(), account.region(), account.countryCode(),
                account.restrictedProcessing(), account.staff());
    }

    /** True when the account state permits authentication right now. */
    static boolean canAuthenticate(NexoraPrincipal.AccountState state) {
        return state.canAuthenticate();
    }
}
