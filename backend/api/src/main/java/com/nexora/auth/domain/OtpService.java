package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.OtpChallengeRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * Issues and verifies one-time codes sent to a contact point.
 *
 * <h2>Issuing supersedes</h2>
 * A new code invalidates every outstanding one for the same destination and purpose. Without that, "send
 * me another code" would <em>add</em> to the number of currently-valid codes, and each resend would widen
 * the guess space instead of replacing it.
 *
 * <h2>Verifying counts the attempt first</h2>
 * The attempt counter is incremented and flushed before the comparison result is used, so a wrong guess
 * costs a guess even if the caller's transaction later rolls back. The counter lives on the challenge row
 * rather than in a request-scoped counter, so it cannot be reset by opening a new connection or rotating
 * IP addresses.
 *
 * <h2>Uniform failure</h2>
 * Wrong code, expired code, exhausted attempts and unknown destination are distinguished only where the
 * client can act differently: {@code OTP_EXPIRED} tells the user to request a new one, and everything
 * else is {@code OTP_INVALID}. Reporting "no challenge for that address" would turn code entry into an
 * account-existence probe.
 */
@Service
public class OtpService {

    private static final Logger log = LoggerFactory.getLogger(OtpService.class);

    /** Six digits, safe only in combination with the 5-attempt cap and the 10-minute expiry. */
    private static final int CODE_DIGITS = 6;
    private static final short MAX_ATTEMPTS = 5;

    public static final Duration EMAIL_VERIFICATION_TTL = Duration.ofMinutes(30);
    public static final Duration DEFAULT_TTL = Duration.ofMinutes(10);

    private final OtpChallengeRepository challenges;
    private final AttemptLedger attemptLedger;
    private final Clock clock;
    private final String pepper;

    public OtpService(OtpChallengeRepository challenges,
                      AttemptLedger attemptLedger,
                      Clock clock,
                      NexoraProperties properties) {
        this.challenges = challenges;
        this.attemptLedger = attemptLedger;
        this.clock = clock;
        this.pepper = properties.secrets().contactLookupPepper().reveal();
    }

    /**
     * Creates a challenge and returns the plaintext code.
     *
     * <p>The plaintext is returned rather than sent from here so that delivery stays the caller's
     * decision — the same challenge mechanism serves email today and would serve SMS unchanged.
     *
     * @param userId      may be null for a pre-account challenge
     * @param destination the raw contact value; only its peppered hash is stored
     */
    @Transactional
    public IssuedCode issue(UUID userId,
                            OtpChallengeEntity.Purpose purpose,
                            OtpChallengeEntity.Channel channel,
                            String destination,
                            Duration ttl) {
        Instant now = clock.instant();
        byte[] destinationHash = hashDestination(destination);

        challenges.supersede(destinationHash, purpose.name(), now);

        String code = Hashing.randomNumericCode(CODE_DIGITS);
        UUID challengeId = Uuid7.generate();
        Instant expiresAt = now.plus(ttl);

        challenges.save(new OtpChallengeEntity(
                challengeId, userId, purpose, channel, destinationHash,
                Hashing.sha256(code), MAX_ATTEMPTS, now, expiresAt));

        log.debug("Issued {} challenge {} valid until {}", purpose, challengeId, expiresAt);
        return new IssuedCode(challengeId, code, expiresAt, ttl);
    }

    /**
     * Verifies a code and consumes the challenge.
     *
     * @return the verified challenge, whose {@code userId} the caller acts on
     * @throws NexoraException {@code OTP_EXPIRED} or {@code OTP_INVALID}
     */
    @Transactional
    public OtpChallengeEntity verify(OtpChallengeEntity.Purpose purpose,
                                     String destination,
                                     String code) {
        Instant now = clock.instant();
        byte[] destinationHash = hashDestination(destination);

        OtpChallengeEntity challenge = challenges
                .findNewestOpen(destinationHash, purpose.name(), now)
                .orElseThrow(() -> {
                    // Covers "never issued", "already consumed", "expired" and "attempts
                    // exhausted". All one answer, so code entry is not an existence oracle.
                    log.debug("No open {} challenge for the presented destination", purpose);
                    return new NexoraException(ErrorCode.OTP_INVALID);
                });

        if (challenge.isExpired(now)) {
            throw new NexoraException(ErrorCode.OTP_EXPIRED);
        }

        // The guess is charged in its own transaction, before the answer is known. Doing this with
        // challenge.recordFailedAttempt() + save() would be rolled back by the throw below, leaving
        // the counter permanently at zero and the attempt cap permanently inert.
        int attempts = attemptLedger.chargeOtpAttempt(challenge.getId());
        if (attempts < 1 || attempts > challenge.getMaxAttempts()) {
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        if (!Hashing.constantTimeEquals(challenge.getCodeHash(), Hashing.sha256(code))) {
            log.debug("Incorrect code for challenge {} ({} of {} attempts used)",
                    challenge.getId(), attempts, challenge.getMaxAttempts());
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        // Also a targeted update: the entity in this persistence context still believes attempts is
        // whatever it was at load time, so saving it would undo the charge.
        attemptLedger.consumeOtpChallenge(challenge.getId());

        log.debug("Consumed {} challenge {}", purpose, challenge.getId());
        return challenge;
    }

    /** Whether an open challenge exists, so a resend can be reported honestly. */
    @Transactional
    public boolean hasOpenChallenge(OtpChallengeEntity.Purpose purpose, String destination) {
        return challenges
                .findNewestOpen(hashDestination(destination), purpose.name(), clock.instant())
                .isPresent();
    }

    /** Invalidates only this account's recovery proofs, in the same security-change transaction. */
    @Transactional
    public void invalidateAccountRecovery(UUID userId, Instant now) {
        challenges.invalidateAccountRecovery(userId, now);
    }

    private byte[] hashDestination(String destination) {
        return Hashing.hmacSha256(pepper, destination.strip().toLowerCase(java.util.Locale.ROOT));
    }

    /** A freshly issued code, ready to hand to a delivery channel. */
    public record IssuedCode(UUID challengeId, String code, Instant expiresAt, Duration validFor) {

        /** Never prints the code. */
        @Override
        public String toString() {
            return "IssuedCode[challengeId=%s, expiresAt=%s]".formatted(challengeId, expiresAt);
        }
    }
}
