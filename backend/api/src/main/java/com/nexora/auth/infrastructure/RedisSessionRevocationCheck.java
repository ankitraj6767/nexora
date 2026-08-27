package com.nexora.auth.infrastructure;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.security.SessionRevocationCheck;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Primary;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.util.UUID;

/**
 * Out-of-band revocation check, consulted on every authenticated request.
 *
 * <h2>Why this exists when tokens already expire</h2>
 * An access token lives 15 minutes. Without this check, a logout, a password change, a suspension or a
 * staff offboarding would leave a 15-minute window in which the old token still works. For the cases
 * that matter — a stolen device, an account-takeover response — that window is the whole problem.
 *
 * <h2>Why the set holds session ids and not tokens</h2>
 * Revoking a token would need every outstanding token enumerated. Revoking a session invalidates every
 * token descended from that login with one write, which is what "sign out this device" and "sign out
 * everywhere" actually mean.
 *
 * <h2>Fail open, deliberately</h2>
 * On a Redis failure this returns {@code false} (not revoked). That is a documented trade
 * ({@code adr/0003}): failing closed would sign out every user during a Redis blip, and the exposure
 * is bounded to at most the remaining token lifetime for the small set of sessions revoked in that
 * window. The security-critical <em>rate limiters</em> make the opposite choice and fail closed,
 * because there the cost of failing open is unbounded.
 *
 * <p>Every degradation is counted so an operator can see that revocation is not currently enforced.
 */
@Service
@Primary
public class RedisSessionRevocationCheck implements SessionRevocationCheck {

    private static final Logger log = LoggerFactory.getLogger(RedisSessionRevocationCheck.class);
    private static final String KEY_PREFIX = "nexora:v1:revoked-session:";

    private final StringRedisTemplate redis;
    private final MeterRegistry meterRegistry;
    /** Only needs to outlive the access token: after that, expiry does the work. */
    private final Duration retention;

    public RedisSessionRevocationCheck(StringRedisTemplate redis,
                                       MeterRegistry meterRegistry,
                                       NexoraProperties properties) {
        this.redis = redis;
        this.meterRegistry = meterRegistry;
        this.retention = properties.jwt().accessTokenTtl().plusMinutes(5);
    }

    @Override
    public boolean isRevoked(UUID sessionId) {
        if (sessionId == null) {
            return true;
        }
        try {
            return Boolean.TRUE.equals(redis.hasKey(KEY_PREFIX + sessionId));
        } catch (RuntimeException e) {
            meterRegistry.counter("nexora_session_revocation_check_degraded_total").increment();
            log.warn("Session revocation check unavailable; failing OPEN for the remaining token "
                    + "lifetime. Cause: {}", e.getMessage());
            return false;
        }
    }

    @Override
    public void revoke(UUID sessionId) {
        if (sessionId == null) {
            return;
        }
        try {
            redis.opsForValue().set(KEY_PREFIX + sessionId, "1", retention);
            meterRegistry.counter("nexora_session_revoked_total").increment();
        } catch (RuntimeException e) {
            // The database row is already marked revoked, so the session is dead on the next
            // principal load. This only loses the fast path, and that is worth an error because
            // it means a "sign out everywhere" is slower to take effect than promised.
            log.error("Could not publish session revocation for {}. The session is revoked in the "
                    + "database and will stop working on the next principal load. Cause: {}",
                    sessionId, e.getMessage());
        }
    }
}
