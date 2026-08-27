package com.nexora.auth.domain;

import java.time.Instant;
import java.util.UUID;

/**
 * A live session and the two tokens that operate it.
 *
 * <p>This is the only object in the codebase that holds a plaintext refresh token, and it exists for
 * exactly as long as it takes to serialise the response. Neither token is persisted: the access token is
 * stateless, and only {@code sha256(refreshToken)} reaches {@code auth_refresh_token}.
 *
 * @param sessionId          the session these tokens belong to
 * @param accessToken        short-lived bearer token, 15 minutes
 * @param accessExpiresAt    when the access token stops verifying
 * @param expiresInSeconds   the same, as a duration, because that is what clients schedule against
 * @param refreshToken       single-use, rotates on every use
 * @param refreshExpiresAt   the outer bound on the session without re-authentication
 */
public record IssuedSession(
        UUID sessionId,
        String accessToken,
        Instant accessExpiresAt,
        long expiresInSeconds,
        String refreshToken,
        Instant refreshExpiresAt
) {

    /** Never prints either token. */
    @Override
    public String toString() {
        return "IssuedSession[sessionId=%s, accessExpiresAt=%s, refreshExpiresAt=%s]"
                .formatted(sessionId, accessExpiresAt, refreshExpiresAt);
    }
}
