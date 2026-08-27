package com.nexora.platform.security;

import java.util.UUID;

/**
 * Fast "has this session been revoked" check, consulted on every authenticated request.
 *
 * <p>An access token is valid for 15 minutes, which is a 15-minute window in which a logged-out,
 * password-changed, or suspended user could still act. That window is unacceptable for the cases that
 * matter — a stolen device, an account takeover response, a staff offboarding — so revocation is
 * checked out-of-band rather than relying on expiry alone.
 *
 * <p>Implemented in the {@code auth} module over a Redis set of revoked session ids with a TTL equal to
 * the access-token lifetime. Entries are added on logout, logout-all, password change, MFA change,
 * refresh-reuse detection, and suspension.
 *
 * <h2>Failure behaviour: fail open, on purpose</h2>
 * When Redis is unavailable this returns {@code false} (not revoked). That is a deliberate,
 * documented trade: failing closed would sign every user out during a Redis blip, and the exposure is
 * bounded to at most the 15-minute token lifetime for the small set of sessions revoked in that
 * window. The security-critical limiters make the opposite choice and fail <i>closed</i>
 * ({@code adr/0003}), because there the cost of failing open is unbounded.
 *
 * <p>Implementations must log at warn level when they degrade, so an operator can see it.
 */
public interface SessionRevocationCheck {

    /** @return true when the session is known to be revoked and the request must be rejected */
    boolean isRevoked(UUID sessionId);

    /** Marks a session revoked for at least the access-token lifetime. */
    void revoke(UUID sessionId);

    /**
     * No-op implementation used by deployables that do not authenticate requests (the workers
     * process) and as a safe default before the {@code auth} module is wired.
     */
    SessionRevocationCheck ALWAYS_VALID = new SessionRevocationCheck() {
        @Override
        public boolean isRevoked(UUID sessionId) {
            return false;
        }

        @Override
        public void revoke(UUID sessionId) {
            // no-op
        }
    };
}
