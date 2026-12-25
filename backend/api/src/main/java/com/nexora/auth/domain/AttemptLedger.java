package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.MfaChallengeRepository;
import com.nexora.auth.infrastructure.OtpChallengeRepository;
import com.nexora.auth.infrastructure.RefreshTokenRepository;
import com.nexora.auth.infrastructure.SessionRepository;
import com.nexora.platform.security.SessionRevocationCheck;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.UUID;

/**
 * Writes that must survive the rejection they justify.
 *
 * <h2>The bug this class exists to prevent</h2>
 * Consider the obvious implementation of an attempt cap:
 *
 * <pre>{@code
 * @Transactional
 * void verify(String code) {
 *     challenge.recordFailedAttempt();      // attempts = 1
 *     repository.save(challenge);
 *     if (!matches(code)) {
 *         throw new NexoraException(OTP_INVALID);   // <-- rolls the increment back
 *     }
 * }
 * }</pre>
 *
 * The throw rolls back the transaction, and the increment goes with it. The counter never leaves zero,
 * so the cap never fires, and a six-digit code becomes brute-forceable at whatever rate the HTTP layer
 * allows. The code reads as though the control is present; it is not. This was a real defect in this
 * codebase, caught by the end-to-end smoke test rather than by inspection, which is precisely why the
 * smoke test asserts on the <em>second</em> use of a replayed token rather than only the first.
 *
 * <p>The same shape breaks refresh-token family revocation: revoking the family and then throwing
 * {@code SESSION_REVOKED} in the same transaction un-revokes it on the way out.
 *
 * <h2>Why {@code REQUIRES_NEW}, and why targeted updates</h2>
 * Each method here runs in its own transaction, which commits before the caller throws. Every one is a
 * targeted {@code UPDATE … WHERE id = ?} rather than an entity save, for two reasons:
 *
 * <ol>
 *   <li>The caller must not hold a write lock on the same row, or the inner transaction would block on
 *       the outer one forever. Reading the entity is fine; writing it is not.</li>
 *   <li>An entity loaded before this runs holds a stale {@code attempts} value. Saving it afterwards
 *       would write the old count back and silently undo the charge — the original bug wearing a
 *       different hat.</li>
 * </ol>
 *
 * <p>Callers therefore read challenges but never save them; every mutation of a challenge row goes
 * through this class.
 */
@Service
public class AttemptLedger {

    private static final Logger log = LoggerFactory.getLogger(AttemptLedger.class);

    private final OtpChallengeRepository otpChallenges;
    private final MfaChallengeRepository mfaChallenges;
    private final RefreshTokenRepository refreshTokens;
    private final SessionRepository sessions;
    private final SessionRevocationCheck revocationCheck;
    private final Clock clock;

    public AttemptLedger(OtpChallengeRepository otpChallenges,
                         MfaChallengeRepository mfaChallenges,
                         RefreshTokenRepository refreshTokens,
                         SessionRepository sessions,
                         SessionRevocationCheck revocationCheck,
                         Clock clock) {
        this.otpChallenges = otpChallenges;
        this.mfaChallenges = mfaChallenges;
        this.refreshTokens = refreshTokens;
        this.sessions = sessions;
        this.revocationCheck = revocationCheck;
        this.clock = clock;
    }

    /**
     * Charges one guess against an OTP challenge.
     *
     * @return the number of attempts after the charge, so the caller can tell the user how many remain
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public int chargeOtpAttempt(UUID challengeId) {
        // Enforce the remaining budget at the database update, not just on the entity the caller
        // read before concurrent attempts or resends. A refusal is the same generic OTP failure.
        if (otpChallenges.incrementAttempts(challengeId, clock.instant()) != 1) {
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }
        return otpChallenges.findById(challengeId)
                .map(OtpChallengeEntity::getAttempts)
                .map(Short::intValue)
                .orElseThrow(() -> new NexoraException(ErrorCode.OTP_INVALID));
    }

    /** Marks an OTP challenge used. Only ever called on the success path. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void consumeOtpChallenge(UUID challengeId) {
        if (otpChallenges.markConsumed(challengeId, clock.instant()) != 1) {
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }
    }

    /** Charges one guess against a pending MFA login. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public int chargeMfaAttempt(UUID challengeId) {
        if (mfaChallenges.incrementAttempts(challengeId, clock.instant()) != 1) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        return mfaChallenges.findById(challengeId)
                .map(MfaChallengeEntity::getAttempts)
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
    }

    /** A verified second factor opens a session only if this single-use ticket claim wins. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void consumeMfaChallenge(UUID challengeId) {
        if (mfaChallenges.claimConsumed(challengeId, clock.instant()) != 1) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
    }

    /**
     * Burns an MFA ticket outright.
     *
     * <p>Used when the ticket is presented from a device other than the one that passed the password
     * step. The ticket is destroyed rather than merely charged an attempt, because a device mismatch is
     * not a typo.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void burnMfaChallenge(UUID challengeId) {
        mfaChallenges.markConsumed(challengeId, clock.instant());
    }

    /**
     * Ends a refresh-token lineage and the session behind it.
     *
     * <p>The response to a replayed refresh token. Committed independently so that the
     * {@code SESSION_REVOKED} thrown immediately afterwards cannot undo it
     * ({@code THREAT_MODEL.md} T-03).
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void revokeFamilyAndSession(UUID familyId, UUID sessionId, UUID userId, String reason) {
        Instant now = clock.instant();

        int revokedTokens = refreshTokens.revokeFamily(familyId, reason, now);
        int revokedSessions = sessions.revokeById(sessionId, reason, now);

        // The database row is authoritative; this only makes the revocation take effect before the
        // next principal load rather than at it.
        revocationCheck.revoke(sessionId);

        log.warn("Revoked refresh family {} for user {} (reason={}): {} token(s), {} session(s)",
                familyId, userId, reason, revokedTokens, revokedSessions);
    }

    /** Ends a lineage without touching the session. Used for a device mismatch on refresh. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void revokeFamily(UUID familyId, String reason) {
        int revoked = refreshTokens.revokeFamily(familyId, reason, clock.instant());
        log.warn("Revoked refresh family {} (reason={}): {} token(s)", familyId, reason, revoked);
    }
}
