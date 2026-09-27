package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.DeviceChallengeStore;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Set;

/**
 * Redeems a new-device verification ticket ({@code POST /api/v1/auth/login/device/verify}) and re-sends its code.
 *
 * <p>The same shape as MFA completion, deliberately: rate limited per address before the ticket is even looked up,
 * then per account; the ticket is bound to the device that passed the password step and burned if presented from
 * another; the attempt is charged in its own transaction before the answer is known; the code is compared in
 * constant time; success consumes the ticket, marks the device trusted and opens the session through
 * {@link LoginService#completeLogin}, so session creation, the success event and the new-device alert are the same
 * as every other sign-in.
 *
 * <p>Every refusal about the ticket itself — unknown, expired, consumed, out of attempts, wrong device — is the same
 * {@code SESSION_REVOKED}, so the endpoint does not tell anybody which of those it was. A wrong code is
 * {@code OTP_INVALID}.
 */
@Service
public class DeviceVerificationService {

    private static final Logger log = LoggerFactory.getLogger(DeviceVerificationService.class);

    private final DeviceChallengeStore store;
    private final DeviceChallengeIssuer issuer;
    private final LoginService loginService;
    private final RateLimiter rateLimiter;
    private final Clock clock;

    public DeviceVerificationService(DeviceChallengeStore store, DeviceChallengeIssuer issuer,
                                     LoginService loginService, RateLimiter rateLimiter, Clock clock) {
        this.store = store;
        this.issuer = issuer;
        this.loginService = loginService;
        this.rateLimiter = rateLimiter;
        this.clock = clock;
    }

    @Transactional
    public LoginOutcome complete(String ticket, String code, ClientContext client) {
        Instant now = clock.instant();
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.OTP_VERIFY, RateLimiter.ipKey(client.ipAddress()))));

        DeviceChallengeStore.Challenge challenge = openChallenge(ticket, client, now);

        rateLimiter.consumeOrThrow(RateLimitPolicy.OTP_VERIFY, RateLimiter.userKey(challenge.userId()));
        store.chargeAttempt(challenge.id());

        byte[] presented = DeviceChallengeIssuer.codeHash(challenge.id(), code == null ? "" : code.strip());
        if (!Hashing.constantTimeEquals(presented, challenge.codeHash())) {
            log.debug("New-device code rejected for {} ({} of {} attempts used)", challenge.userId(),
                    challenge.attempts() + 1, challenge.maxAttempts());
            throw new NexoraException(ErrorCode.OTP_INVALID);
        }
        if (!store.consume(challenge.id(), now)) {
            // A concurrent redemption won. One ticket, one session.
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }

        AccountDirectory.Account account = loginService.accountById(challenge.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!account.state().canAuthenticate()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
        if (loginService.lockedOut(account.userId())) {
            throw NexoraException.rateLimited(LoginService.LOCKOUT_DURATION.toSeconds());
        }

        if (challenge.deviceIdHash() != null) {
            store.trust(Uuid7.generate(), account.userId(), challenge.deviceIdHash(), challenge.platform(),
                    challenge.channel(), now);
        }
        log.info("New device verified for {} via {}", account.userId(), challenge.channel());
        // The emailed code is not a second factor — it proves the mailbox, not the person — so the session's AMR is
        // the first factor alone and a step-up still asks for a real one.
        return loginService.completeLogin(account, Set.of(challenge.firstFactor()), client);
    }

    /** Sends a new code on the same ticket, up to {@code max-resends} times. */
    @Transactional
    public LoginOutcome.DeviceVerificationRequired resend(String ticket, ClientContext client) {
        Instant now = clock.instant();
        rateLimiter.consumeOrThrow(RateLimitPolicy.OTP_VERIFY, RateLimiter.ipKey(client.ipAddress()));
        DeviceChallengeStore.Challenge challenge = openChallenge(ticket, client, now);
        return issuer.resend(challenge, ticket, client);
    }

    private DeviceChallengeStore.Challenge openChallenge(String ticket, ClientContext client, Instant now) {
        if (ticket == null || ticket.isBlank()) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        DeviceChallengeStore.Challenge challenge = store.findByTicketHash(Hashing.sha256(ticket))
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!challenge.isOpen(now)) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        if (!client.matchesDevice(challenge.deviceIdHash())) {
            store.burn(challenge.id(), now);
            log.warn("New-device ticket {} presented from a different device; burned", challenge.id());
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        return challenge;
    }
}
