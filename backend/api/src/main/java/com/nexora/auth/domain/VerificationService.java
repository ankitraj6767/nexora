package com.nexora.auth.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.security.api.LoginEventRecorder;
import com.nexora.security.domain.LoginEventEntity;
import com.nexora.socialgraph.api.Invites;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Email verification, and the sign-in that follows it.
 *
 * <h2>Verification signs the user in</h2>
 * A correct code proves control of the mailbox, which is exactly the proof a login demands — so making
 * the user type their password again immediately afterwards is friction with no security benefit. The
 * session's {@code amr} is {@code otp}, which is accurate: a factor was used, and it was not a password.
 *
 * <p>That accuracy matters downstream. Because {@code amr} contains {@code otp}, the session is
 * MFA-satisfied and {@code lastStepUpAt} is set at creation, so a user who just verified can change their
 * password without a second challenge — and a user who signed in with a password alone cannot.
 */
@Service
public class VerificationService {

    private static final Logger log = LoggerFactory.getLogger(VerificationService.class);

    private final OtpService otp;
    private final AccountDirectory accounts;
    private final TokenIssuer tokenIssuer;
    private final RateLimiter rateLimiter;
    private final LoginEventRecorder loginEvents;
    private final Invites invites;

    public VerificationService(OtpService otp,
                              AccountDirectory accounts,
                              TokenIssuer tokenIssuer,
                              RateLimiter rateLimiter,
                              LoginEventRecorder loginEvents,
                              Invites invites) {
        this.otp = otp;
        this.accounts = accounts;
        this.tokenIssuer = tokenIssuer;
        this.rateLimiter = rateLimiter;
        this.loginEvents = loginEvents;
        this.invites = invites;
    }

    /**
     * Verifies an emailed code, activates the account, and opens a session.
     *
     * @throws NexoraException {@code OTP_INVALID}, {@code OTP_EXPIRED} or {@code CONTACT_ALREADY_VERIFIED}
     */
    @Transactional
    public IssuedSession verifyEmail(String email, String code, ClientContext client) {
        // Fails CLOSED: this is a 6-digit secret, and the challenge's own attempt cap is per-challenge
        // while this is per-destination across challenges.
        rateLimiter.consumeAllOrThrow(java.util.List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.accountKey(email)),
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.ipKey(client.ipAddress()))));

        OtpChallengeEntity challenge = otp.verify(
                OtpChallengeEntity.Purpose.EMAIL_VERIFICATION, email, code);

        UUID userId = challenge.getUserId();
        if (userId == null) {
            // A challenge with no account attached cannot activate anything. Treated as invalid
            // rather than as a server error, because from the caller's side it is simply a code that
            // does not work.
            log.warn("Email verification challenge {} has no account attached", challenge.getId());
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }

        accounts.completeEmailVerification(userId, email);

        // An account that registered through an invite link follows its inviter now, not at registration: an
        // unverified sign-up must not be able to attach itself to somebody's followers. No-op otherwise.
        invites.completeRegistration(userId);

        IssuedSession session = tokenIssuer.openSession(userId, Set.of("otp"), client);

        loginEvents.record(LoginEventRecorder.Attempt.success(
                userId, "otp", client.ipAddress(), client.approximateCity(),
                client.deviceIdHash(), client.platform(), client.appVersion(), session.sessionId()));

        log.info("Verified and signed in account {}", userId);
        return session;
    }

    /**
     * Records a failed verification for the security timeline.
     *
     * <p>Separate from the rejection itself so that the rejection can happen inside a transaction that
     * rolls back while the evidence, written {@code REQUIRES_NEW}, survives.
     */
    void recordFailure(UUID userId, ClientContext client, String reason) {
        loginEvents.record(LoginEventRecorder.Attempt.failure(
                userId, LoginEventEntity.Outcome.FAILED_MFA, reason, "otp",
                client.ipAddress(), client.deviceIdHash(), client.platform(), client.appVersion()));
    }
}
