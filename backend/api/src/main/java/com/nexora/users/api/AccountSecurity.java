package com.nexora.users.api;

import java.util.UUID;

/**
 * The two things the account-lifecycle path needs from {@code auth}: prove the owner is present, and end their
 * sessions.
 *
 * <h2>Why the interface lives here and not in {@code auth}</h2>
 * {@code users} is the consumer, so it declares the shape it needs and {@code auth} implements it. The
 * dependency arrow therefore runs {@code auth -> users.api}, which is the direction that keeps this narrow:
 * {@code auth} exposes exactly these two capabilities to the rest of the system rather than a general
 * "credentials and sessions" surface that any module could reach into. It is the same inversion used for
 * {@code notifications.api.NotificationPreferenceCheck}.
 *
 * <h2>Why deletion confirms a password rather than requiring a step-up</h2>
 * A step-up ({@code POST /api/v1/auth/step-up}) accepts a TOTP code or a recovery code and deliberately
 * <em>never</em> a password. Recovery codes are only issued at TOTP enrolment, so an account with no second
 * factor cannot step up at all — and gating deletion on a step-up would make account deletion impossible for
 * the majority of accounts. Erasure is a right, not a premium feature for people who enrolled a factor.
 *
 * <p>So deletion takes the current password in the request body, exactly as a password change does, and for the
 * reason {@code PasswordService} already gives: re-verifying the password is not redundant with the session
 * because it defends the window in which a device is unlocked and unattended.
 *
 * <p>The alternative considered and rejected was adding a password-backed step-up endpoint. That would have been
 * a wider change than it looks: {@code stepUpMinutes} has no strength dimension, so a password step-up would
 * immediately satisfy {@code DELETE /api/v1/auth/mfa/totp} as well — letting somebody with a stolen session and
 * a phished password remove the second factor, which is precisely what that step-up requirement exists to stop.
 */
public interface AccountSecurity {

    /**
     * Whether {@code password} is the account's current password.
     *
     * <p>Returns a boolean rather than throwing, so the caller decides what a failure means. It matters here:
     * the deletion path wants {@code INVALID_CREDENTIALS}, and a future re-authentication prompt may want to
     * count attempts instead.
     *
     * <p>Returns false — never true — when the account has no password credential at all. An account that
     * authenticates by some other means cannot confirm a password it does not have, and defaulting to true
     * would make the confirmation skippable by whoever could arrange for the credential row to be missing.
     * Today every account has one, because password is the only sign-in method implemented.
     *
     * <p>Constant-time comparison and hashing cost are the implementation's problem, not the caller's.
     */
    boolean confirmsPassword(UUID userId, String password);

    /**
     * Ends every session for the account, including the caller's own.
     *
     * <p>No "except this one" parameter, unlike the password-change path. Every caller here is deactivating or
     * deleting, and a surviving session on the device in your hand is the one case where the exception would be
     * wrong: the button said you would be signed out.
     *
     * @param reason recorded on the revocation for the sessions endpoint to show
     * @return how many were ended. Used in the log line — a deactivation reporting zero sessions while the
     *         caller demonstrably has one is how you find out revocation has stopped working
     */
    int revokeAllSessions(UUID userId, String reason);
}
