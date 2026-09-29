package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.WebauthnChallengeRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.UUID;

/**
 * Spends a WebAuthn ceremony in a transaction of its own.
 *
 * <p>The same reasoning as {@link AttemptLedger}, for the challenge rather than the MFA ticket. A ceremony is spent
 * before the signature is checked, and the rejection that follows a bad signature throws — which, inside the
 * caller's transaction, would roll the spend back and leave the nonce live for another try. {@code REQUIRES_NEW}
 * commits the spend first, so a presented challenge is gone whatever the verification then decides.
 *
 * <p>A separate bean rather than a method on {@code WebauthnService}: a self-invocation would bypass the proxy and
 * with it the propagation setting, which is exactly the failure this class exists to prevent.
 */
@Service
public class WebauthnCeremonyLedger {

    private final WebauthnChallengeRepository challenges;

    public WebauthnCeremonyLedger(WebauthnChallengeRepository challenges) {
        this.challenges = challenges;
    }

    /**
     * Marks the ceremony consumed, committed independently of the caller.
     *
     * @return true when this call spent it; false when a concurrent completion already had, in which case exactly
     *         one of the two may proceed and it is not this one
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean spend(UUID ceremonyId, Instant now) {
        return challenges.markConsumed(ceremonyId, now) == 1;
    }
}
