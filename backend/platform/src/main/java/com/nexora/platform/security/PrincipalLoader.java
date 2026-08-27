package com.nexora.platform.security;

import java.util.Optional;
import java.util.UUID;

/**
 * Loads a {@link NexoraPrincipal} from the database.
 *
 * <p>Implemented by the {@code identity} module. Declared here because {@code platform} owns the
 * filter chain and must be able to populate a principal without importing a domain module
 * ({@code MODULE_BOUNDARIES.md} rule 2).
 *
 * <h2>Why this exists at all</h2>
 * The JWT carries only {@code sub}, {@code sid}, {@code iat}, {@code exp}, {@code iss}, {@code aud},
 * {@code jti} and {@code amr}. There is <b>no role or permission claim</b>. Every request therefore
 * resolves the caller's current roles from {@code identity_user_role}, cached briefly in Redis. The
 * cost is one cache hit; the benefit is that a suspension, a role revocation, or a staff offboarding
 * takes effect in seconds rather than at token expiry ({@code adr/0007}).
 *
 * <p>Implementations must:
 * <ul>
 *   <li>return {@link Optional#empty()} when the session is revoked, expired, or belongs to a deleted
 *       account — the caller turns that into {@code 401}, not {@code 403};</li>
 *   <li>never trust anything from the request other than the verified {@code userId} and
 *       {@code sessionId};</li>
 *   <li>be fast enough for the hot path (target under 2 ms p99), which is why the result is cached and
 *       the cache is invalidated on {@code UserRoleGranted}, {@code UserRoleRevoked} and
 *       {@code UserStateChanged}.</li>
 * </ul>
 */
public interface PrincipalLoader {

    /**
     * @param userId    verified subject from the token
     * @param sessionId verified session id from the token
     * @return the principal, or empty when the session is no longer valid
     */
    Optional<NexoraPrincipal> load(UUID userId, UUID sessionId);

    /** Drops the cached principal for a user. Called on role, state and trust-level changes. */
    void invalidate(UUID userId);
}
