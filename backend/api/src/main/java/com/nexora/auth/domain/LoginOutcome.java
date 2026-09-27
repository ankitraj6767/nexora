package com.nexora.auth.domain;

import java.time.Instant;
import java.util.Set;

/**
 * What a password check produced.
 *
 * <p>A sealed type rather than a nullable field or a status enum, so that a caller physically cannot
 * hand back tokens for a login that only got halfway. The compiler enforces that both branches are
 * handled, which is the correct level of rigour for the one place in the system where "nearly
 * authenticated" is a real state.
 */
public sealed interface LoginOutcome {

    /**
     * The login completed.
     *
     * @param reactivated true when this sign-in brought a deactivated account back. Surfaced rather than
     *                    silent: a state change to somebody's account that they caused but were not told
     *                    about is one they will discover later and not understand
     */
    record Authenticated(IssuedSession session, boolean newDevice, boolean reactivated)
            implements LoginOutcome {
    }

    /**
     * The password was correct and a second factor is required.
     *
     * @param mfaTicket opaque, single-use, 5-minute ticket. Only its {@code sha256} is stored, and it is
     *                  bound to the device that passed the password step
     * @param methods   which factors this account can use, e.g. {@code totp}, {@code recovery-code}
     * @param expiresAt when the ticket stops working
     */
    record MfaRequired(String mfaTicket, Set<String> methods, Instant expiresAt)
            implements LoginOutcome {

        /** Never prints the ticket. */
        @Override
        public String toString() {
            return "MfaRequired[methods=%s, expiresAt=%s]".formatted(methods, expiresAt);
        }
    }

    /**
     * The password was right, the device is not recognised, and policy asks for a code sent to the account's
     * verified contact before a session opens. See {@code DeviceVerificationService}.
     *
     * @param ticket          redeemed with the code at {@code POST /api/v1/auth/login/device/verify}. Never
     *                        accepted by the MFA endpoint, and the MFA ticket is never accepted here
     * @param channel         {@code EMAIL} or {@code SMS}
     * @param destinationHint a mask of where the code went
     */
    record DeviceVerificationRequired(String ticket, String channel, String destinationHint, Instant expiresAt)
            implements LoginOutcome {
        @Override
        public String toString() {
            return "DeviceVerificationRequired[channel=%s, expiresAt=%s]".formatted(channel, expiresAt);
        }
    }
}
