package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.MfaChallengeRepository;
import com.nexora.auth.infrastructure.RecoveryCodeRepository;
import com.nexora.auth.infrastructure.SessionRepository;
import com.nexora.auth.infrastructure.TotpRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.crypto.SecretBox;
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
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * TOTP enrolment, second-factor verification, recovery codes and step-up.
 *
 * <h2>Enrolment is two steps and only the second one counts</h2>
 * {@link #beginTotpEnrolment} stores an <em>unconfirmed</em> seed and returns the provisioning URI.
 * {@link #confirmTotpEnrolment} requires a working code before the factor becomes real. Treating step one
 * as enrolment is how users lock themselves out of accounts by scanning nothing — and how an attacker
 * holding a session briefly could add a factor the owner cannot produce.
 *
 * <h2>Recovery codes are shown exactly once</h2>
 * Ten codes, each stored only as a digest. There is no endpoint that re-reads them, because a recovery
 * code the server can hand back is just a second password. Losing them means regenerating, which
 * invalidates the previous set.
 *
 * <h2>Replay within a time step is refused</h2>
 * A TOTP code is valid for its whole 30-second window, so a code read over someone's shoulder would
 * otherwise work for the rest of that window. The actual accepted time step is claimed atomically, and
 * an equal or earlier step is rejected even across the clock-drift window.
 */
@Service
public class MfaService {

    private static final Logger log = LoggerFactory.getLogger(MfaService.class);

    private static final int RECOVERY_CODE_COUNT = 10;

    private final TotpRepository totpStore;
    private final RecoveryCodeRepository recoveryCodes;
    private final MfaChallengeRepository challenges;
    private final AttemptLedger attemptLedger;
    private final SessionRepository sessions;
    private final AccountDirectory accounts;
    private final LoginService loginService;
    private final SecretBox secretBox;
    private final RateLimiter rateLimiter;
    private final LoginEventRecorder loginEvents;
    private final com.nexora.platform.event.DomainEventPublisher events;
    private final Clock clock;
    private final String issuerName;

    public MfaService(TotpRepository totpStore,
                      RecoveryCodeRepository recoveryCodes,
                      MfaChallengeRepository challenges,
                      AttemptLedger attemptLedger,
                      SessionRepository sessions,
                      AccountDirectory accounts,
                      LoginService loginService,
                      SecretBox secretBox,
                      RateLimiter rateLimiter,
                      LoginEventRecorder loginEvents,
                      com.nexora.platform.event.DomainEventPublisher events,
                      Clock clock,
                      NexoraProperties properties) {
        this.totpStore = totpStore;
        this.recoveryCodes = recoveryCodes;
        this.challenges = challenges;
        this.attemptLedger = attemptLedger;
        this.sessions = sessions;
        this.accounts = accounts;
        this.loginService = loginService;
        this.secretBox = secretBox;
        this.rateLimiter = rateLimiter;
        this.loginEvents = loginEvents;
        this.events = events;
        this.clock = clock;
        this.issuerName = properties.branding().productName();
    }

    // ------------------------------------------------------------------ login completion

    /**
     * Redeems an MFA ticket with a TOTP code or a recovery code, and opens the session.
     *
     * @throws NexoraException {@code SESSION_REVOKED} for a bad or expired ticket, {@code OTP_INVALID}
     *         for a bad code
     */
    @Transactional
    public LoginOutcome.Authenticated completeLogin(String ticket, String code, ClientContext client) {
        Instant now = clock.instant();

        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.MFA_VERIFY, RateLimiter.ipKey(client.ipAddress()))));

        MfaChallengeEntity challenge = challenges.findByTicketHash(Hashing.sha256(ticket))
                .orElseThrow(() -> {
                    log.debug("MFA completion rejected: unknown ticket");
                    return new NexoraException(ErrorCode.SESSION_REVOKED);
                });

        if (!challenge.isOpen(now)) {
            log.debug("MFA completion rejected: ticket {} is closed", challenge.getId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        // The ticket is bound to the device that passed the password step. A ticket lifted off one
        // device is worthless on another. Burned in its own transaction so the throw cannot undo it.
        if (!client.matchesDevice(challenge.getDeviceIdHash())) {
            attemptLedger.burnMfaChallenge(challenge.getId());
            log.warn("MFA ticket {} presented from a different device; ticket burned", challenge.getId());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        UUID userId = challenge.getUserId();
        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.userKey(userId));
        var lockedState = accounts.lockStateForSecurityChange(userId)
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        now = clock.instant();

        // Charged before the answer is known, and in its own transaction: the rejection below rolls
        // this transaction back, and a charge that rolls back is not a charge.
        int attempts = attemptLedger.chargeMfaAttempt(challenge.getId());

        FactorResult factor = verifySecondFactor(userId, code, now);

        if (!factor.accepted()) {
            loginEvents.record(LoginEventRecorder.Attempt.failure(
                    userId, LoginEventEntity.Outcome.FAILED_MFA, factor.reason(), "otp",
                    client.ipAddress(), client.deviceIdHash(), client.platform(), client.appVersion()));
            log.debug("MFA code rejected for {} ({} of {} attempts used)",
                    userId, attempts, challenge.remainingAttempts() + attempts);
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        attemptLedger.consumeMfaChallenge(challenge.getId());

        AccountDirectory.Account account = loginService.accountById(userId)
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));

        if (!lockedState.canAuthenticate()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }

        return loginService.completeLogin(LoginService.withLockedState(account, lockedState), LoginService.factors(challenge.getFirstFactor(), "otp"), client);
    }

    // ------------------------------------------------------------------ enrolment

    /**
     * Starts TOTP enrolment and returns the provisioning URI and the seed.
     *
     * <p>The seed is returned <b>once</b>, for the "enter it manually" fallback that every authenticator
     * app needs when a camera is unavailable. It is not readable afterwards.
     */
    @Transactional
    public TotpEnrolment beginTotpEnrolment(NexoraPrincipal actor) {
        Instant now = clock.instant();

        if (totpStore.hasConfirmedTotp(actor.userId())) {
            // Re-enrolling would silently invalidate the working factor. Removing it first is an
            // explicit, step-up-protected action.
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        byte[] secret = Totp.generateSecret();
        TotpEntity enrolment = totpStore.findById(actor.userId()).orElse(null);

        if (enrolment == null) {
            enrolment = new TotpEntity(actor.userId(), secretBox.encrypt(secret), now);
        } else {
            enrolment.replaceSecret(secretBox.encrypt(secret), now);
        }
        totpStore.save(enrolment);

        String accountLabel = accounts.findById(actor.userId())
                .map(account -> "@" + account.handle())
                .orElse(actor.userId().toString());

        log.info("Started TOTP enrolment for {}", actor.userId());
        return new TotpEnrolment(
                Totp.base32Encode(secret),
                Totp.provisioningUri(secret, issuerName, accountLabel));
    }

    /**
     * Confirms enrolment with a working code, and issues the recovery codes.
     *
     * @return the ten recovery codes, shown once and never again
     */
    @Transactional
    public List<String> confirmTotpEnrolment(NexoraPrincipal actor, String code) {
        Instant now = clock.instant();
        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.userKey(actor.userId()));

        TotpEntity enrolment = totpStore.findById(actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        if (enrolment.isConfirmed()) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        byte[] encrypted = enrolment.getSecretEncrypted();
        byte[] secret = secretBox.decrypt(encrypted);
        long step = Totp.verify(secret, code, now, enrolment.getDigits(), enrolment.getPeriodSeconds());
        if (step < 0) {
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }
        // A second confirmation or a concurrent replacement must not issue a second code set.
        if (totpStore.claimConfirmation(actor.userId(), encrypted, now,
                acceptedStep(step, enrolment.getPeriodSeconds())) != 1) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        recordStepUp(actor, now);

        List<String> codes = regenerateRecoveryCodesInternal(actor.userId(), now);

        // No RECOVERY_CODES_REGENERATED alert here even though codes were just issued, because there were no
        // previous codes to invalidate — the alert exists to say "the codes you wrote down no longer work", and
        // on first enrolment that sentence is false. `regenerateRecoveryCodes` raises it; this path does not.
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                actor.userId(), com.nexora.auth.api.SecurityEvents.Kind.SECOND_FACTOR_ADDED, now));

        log.info("Confirmed TOTP enrolment for {} and issued {} recovery codes",
                actor.userId(), codes.size());
        return codes;
    }

    /**
     * Removes the second factor.
     *
     * <p>Requires a recent step-up, enforced by the endpoint declaration rather than here — which is the
     * point of putting step-up in the annotation: it is visible on the route, not buried in a service.
     */
    @Transactional
    public void removeTotp(NexoraPrincipal actor) {
        boolean hadFactor = totpStore.findById(actor.userId()).isPresent();
        totpStore.findById(actor.userId()).ifPresent(totpStore::delete);
        recoveryCodes.deleteByUserId(actor.userId());

        // Only when something was actually removed. Publishing on a no-op would let a caller manufacture
        // alarming alerts in somebody else's tray — not a takeover, but a way to train them to ignore the
        // category, which costs the real alert its effect.
        //
        // This is the most important alert in the file. Removing the owner's factor is how an attacker holding
        // the password locks them out, and it is the last point at which the owner can still act.
        if (hadFactor) {
            events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                    actor.userId(), com.nexora.auth.api.SecurityEvents.Kind.SECOND_FACTOR_REMOVED,
                    clock.instant()));
        }

        log.info("Removed the TOTP factor and recovery codes for {}", actor.userId());
    }

    /** Issues a fresh set of recovery codes, invalidating the previous one. */
    @Transactional
    public List<String> regenerateRecoveryCodes(NexoraPrincipal actor) {
        if (!totpStore.hasConfirmedTotp(actor.userId())) {
            // Recovery codes without a factor to recover from would be a standalone bearer
            // credential, which is strictly worse than no MFA at all.
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        Instant now = clock.instant();
        List<String> codes = regenerateRecoveryCodesInternal(actor.userId(), now);

        // Worth an alert because it is destructive to something the owner holds offline: every code they printed
        // or saved stops working, and unlike a password change there is no prompt that reveals it later.
        events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                actor.userId(), com.nexora.auth.api.SecurityEvents.Kind.RECOVERY_CODES_REGENERATED, now));
        return codes;
    }

    /** How many unused recovery codes remain, so the UI can nudge before they run out. */
    @Transactional(readOnly = true)
    public MfaStatus status(NexoraPrincipal actor) {
        boolean enrolled = totpStore.hasConfirmedTotp(actor.userId());
        return new MfaStatus(
                enrolled,
                enrolled ? recoveryCodes.countUnused(actor.userId()) : 0,
                enrolled ? Set.of("totp", "recovery-code") : Set.of());
    }

    // ------------------------------------------------------------------ step-up

    /**
     * Re-asserts a factor for the current session.
     *
     * <p>Extends the window in which credential changes and case-bound reads are permitted. Accepts a
     * TOTP code when one is enrolled and a recovery code otherwise-never a password, because a password
     * is already in the session and re-typing it proves nothing new.
     */
    @Transactional
    public Instant stepUp(NexoraPrincipal actor, String code) {
        Instant now = clock.instant();
        rateLimiter.consumeOrThrow(RateLimitPolicy.MFA_VERIFY, RateLimiter.userKey(actor.userId()));

        FactorResult factor = verifySecondFactor(actor.userId(), code, now);
        if (!factor.accepted()) {
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        recordStepUp(actor, now);
        log.info("Step-up recorded for session {}", actor.sessionId());
        return now;
    }

    // ------------------------------------------------------------------ internals

    /**
     * Verifies a TOTP code, falling back to a recovery code.
     *
     * <p>Both are tried because the user types them into the same field. A recovery code is
     * distinguishable by shape, but branching on shape would leak which kind the account has.
     */
    private FactorResult verifySecondFactor(UUID userId, String code, Instant now) {
        Optional<TotpEntity> maybeTotp = totpStore.findById(userId)
                .filter(TotpEntity::isConfirmed);

        boolean totpReplay = false;
        if (maybeTotp.isPresent()) {
            TotpEntity enrolment = maybeTotp.get();
            byte[] encrypted = enrolment.getSecretEncrypted();
            long step = Totp.verify(secretBox.decrypt(encrypted), code, now,
                    enrolment.getDigits(), enrolment.getPeriodSeconds());
            if (step >= 0) {
                // Persist the matched step, not the current wall-clock step. The same candidate may
                // be valid on either side of the drift window; the conditional write is the replay
                // gate and prevents simultaneous sessions from both accepting that factor.
                if (totpStore.claimStep(userId, enrolment.getConfirmedAt(), encrypted,
                        acceptedStep(step, enrolment.getPeriodSeconds())) == 1) {
                    return new FactorResult(true, null);
                }
                totpReplay = true;
            }
        }

        // Do not block valid recovery codes just because a TOTP step was used.
        String normalised = Hashing.normaliseRecoveryCode(code);
        if (normalised != null && normalised.length() >= 12) {
            Optional<com.nexora.auth.domain.RecoveryCodeEntity> match =
                    recoveryCodes.findUnused(userId, Hashing.sha256(normalised));
            if (match.isPresent() && recoveryCodes.claimUnused(match.get().getId(), userId, now) == 1) {
                long remaining = recoveryCodes.countUnused(userId);
                log.info("Recovery code consumed for {}; {} remaining", userId, remaining);
                return new FactorResult(true, null);
            }
        }

        return new FactorResult(false, totpReplay ? "TOTP_REPLAY" : "BAD_CODE");
    }

    private static Instant acceptedStep(long step, int periodSeconds) {
        return Instant.ofEpochSecond(Math.multiplyExact(step, (long) periodSeconds));
    }

    private void recordStepUp(NexoraPrincipal actor, Instant now) {
        sessions.findLive(actor.sessionId(), actor.userId()).ifPresent(session -> {
            session.recordStepUp(now);
            session.addAuthMethod("otp", now);
            sessions.save(session);
        });
    }

    private List<String> regenerateRecoveryCodesInternal(UUID userId, Instant now) {
        recoveryCodes.deleteByUserId(userId);

        List<String> plaintext = new ArrayList<>(RECOVERY_CODE_COUNT);
        for (int i = 0; i < RECOVERY_CODE_COUNT; i++) {
            String code = Hashing.randomRecoveryCode();
            plaintext.add(code);
            recoveryCodes.save(new RecoveryCodeEntity(
                    Uuid7.generate(),
                    userId,
                    Hashing.sha256(Hashing.normaliseRecoveryCode(code)),
                    now));
        }
        return List.copyOf(plaintext);
    }

    private record FactorResult(boolean accepted, String reason) {
    }

    /**
     * @param secretBase32   for manual entry when a camera is unavailable
     * @param provisioningUri the {@code otpauth://} URI to render as a QR code
     */
    public record TotpEnrolment(String secretBase32, String provisioningUri) {
        /** Never prints either value. */
        @Override
        public String toString() {
            return "TotpEnrolment[secret and URI withheld]";
        }
    }

    public record MfaStatus(boolean totpEnrolled, long recoveryCodesRemaining, Set<String> methods) {
    }
}
