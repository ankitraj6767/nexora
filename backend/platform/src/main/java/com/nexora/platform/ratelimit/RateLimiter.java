package com.nexora.platform.ratelimit;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Token-bucket rate limiting.
 *
 * <p>A token bucket rather than a fixed window because a fixed window allows a double-rate burst
 * across the boundary — 5 attempts at 14:59 and 5 more at 15:00 is 10 attempts in two seconds, which
 * defeats the point of a login limit.
 *
 * <p>Keys compose several dimensions so the <b>most restrictive</b> bucket wins. Limiting only by
 * account lets an attacker spread across accounts; limiting only by IP is defeated by a proxy pool.
 * {@link #tryConsumeAll} evaluates several buckets and denies if any is exhausted.
 */
public interface RateLimiter {

    /**
     * Attempts to spend {@code cost} tokens.
     *
     * @return the decision, including how long to wait — the caller turns that into {@code Retry-After}
     */
    Decision tryConsume(RateLimitPolicy policy, String key, long cost);

    default Decision tryConsume(RateLimitPolicy policy, String key) {
        return tryConsume(policy, key, 1);
    }

    /**
     * Evaluates several buckets and returns the first denial.
     *
     * <p>Deliberately <b>not</b> atomic across buckets. If a later bucket denies, tokens already spent
     * in earlier buckets are not refunded. That over-counts slightly under contention, which is the
     * correct direction to be wrong for a security control — and making it atomic across independent
     * keys would need a multi-key transaction on the hottest path in the system.
     */
    default Decision tryConsumeAll(List<Bucket> buckets) {
        for (Bucket bucket : buckets) {
            Decision decision = tryConsume(bucket.policy(), bucket.key(), bucket.cost());
            if (!decision.allowed()) {
                return decision;
            }
        }
        return Decision.allowed(Long.MAX_VALUE, Duration.ZERO);
    }

    /** Spends a token or throws {@code 429} with {@code Retry-After}. */
    default void consumeOrThrow(RateLimitPolicy policy, String key) {
        Decision decision = tryConsume(policy, key, 1);
        if (!decision.allowed()) {
            throw NexoraException.rateLimited(decision.retryAfter().toSeconds());
        }
    }

    default void consumeAllOrThrow(List<Bucket> buckets) {
        Decision decision = tryConsumeAll(buckets);
        if (!decision.allowed()) {
            throw NexoraException.rateLimited(decision.retryAfter().toSeconds());
        }
    }

    /** Returns tokens after a rolled-back operation, so a failed write does not consume budget. */
    void refund(RateLimitPolicy policy, String key, long cost);

    /** Clears a bucket. Used by tests and, rarely, by an operator resolving a false positive. */
    void reset(RateLimitPolicy policy, String key);

    // ------------------------------------------------------------------ key builders

    /**
     * Trust-aware per-user key.
     *
     * <p>The trust level is part of the key rather than only part of the policy so that an account
     * promoted from {@code T0} to {@code T1} gets a fresh budget immediately — which is what makes
     * "verify your email to do more" feel like an unlock rather than a delay.
     */
    static String userKey(UUID userId, NexoraPrincipal.TrustLevel trustLevel) {
        return "u:" + userId + ":" + trustLevel.name();
    }

    static String userKey(UUID userId) {
        return "u:" + userId;
    }

    static String ipKey(String ipAddress) {
        return "ip:" + ipAddress;
    }

    /**
     * Per-/24 (IPv4) or per-/48 (IPv6) key.
     *
     * <p>Catches the common case of a signup burst from a single hosting provider's adjacent addresses,
     * which a per-IP limit alone misses entirely.
     */
    static String subnetKey(String ipAddress) {
        if (ipAddress == null || ipAddress.isBlank()) {
            return "net:unknown";
        }
        if (ipAddress.contains(":")) {
            String[] groups = ipAddress.split(":");
            int take = Math.min(3, groups.length);
            return "net:" + String.join(":", java.util.Arrays.copyOf(groups, take));
        }
        int lastDot = ipAddress.lastIndexOf('.');
        return "net:" + (lastDot > 0 ? ipAddress.substring(0, lastDot) : ipAddress);
    }

    static String deviceKey(String deviceId) {
        return "dev:" + (deviceId == null ? "unknown" : deviceId);
    }

    /** Per-pair key, for the notification and message caps that limit one actor toward one target. */
    static String pairKey(UUID actorId, UUID targetId) {
        return "pair:" + actorId + ":" + targetId;
    }

    static String accountKey(String identifier) {
        return "acct:" + identifier;
    }

    /** One bucket in a composite check. */
    record Bucket(RateLimitPolicy policy, String key, long cost) {
        public static Bucket of(RateLimitPolicy policy, String key) {
            return new Bucket(policy, key, 1);
        }
    }

    /**
     * The outcome, with the headers a client needs.
     *
     * @param allowed    whether the request may proceed
     * @param remaining  tokens left after this call
     * @param retryAfter how long until at least one token is available
     * @param degraded   true when the limiter could not be consulted and the fail mode decided
     */
    record Decision(boolean allowed, long remaining, Duration retryAfter, boolean degraded) {

        public static Decision allowed(long remaining, Duration retryAfter) {
            return new Decision(true, remaining, retryAfter, false);
        }

        public static Decision denied(Duration retryAfter) {
            return new Decision(false, 0, retryAfter, false);
        }

        /** Redis unavailable and the policy said allow. Counted and logged so it is visible. */
        public static Decision degradedAllow() {
            return new Decision(true, -1, Duration.ZERO, true);
        }

        /** Redis unavailable and the policy said deny. */
        public static Decision degradedDeny(Duration retryAfter) {
            return new Decision(false, 0, retryAfter, true);
        }

        /** Headers to add to the response, per {@code docs/api/API_SPEC.md} §1.6. */
        public Map<String, String> headers(RateLimitPolicy policy, java.time.Instant now) {
            if (degraded) {
                return Map.of();
            }
            return Map.of(
                    "X-RateLimit-Limit", String.valueOf(policy.capacity()),
                    "X-RateLimit-Remaining", String.valueOf(Math.max(0, remaining)),
                    "X-RateLimit-Reset", String.valueOf(now.plus(retryAfter).getEpochSecond()));
        }

        public ErrorCode errorCode() {
            return ErrorCode.RATE_LIMITED;
        }
    }
}
