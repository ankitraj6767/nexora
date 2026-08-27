package com.nexora.platform.ratelimit;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.data.redis.core.script.RedisScript;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.util.List;

/**
 * Redis-backed token bucket, evaluated atomically in Lua.
 *
 * <h2>Why Lua</h2>
 * A read-modify-write of the bucket over three round trips is a race: two concurrent requests both
 * read "1 token left" and both proceed. For a login limiter that race is the whole vulnerability. The
 * script runs server-side in Redis, so refill and consume are a single atomic operation and the limit
 * holds under any amount of concurrency.
 *
 * <h2>Why lazy refill</h2>
 * The bucket stores {@code (tokens, lastRefillMillis)} and computes the refill on read rather than
 * being topped up by a background job. No timers, no drift, and a bucket nobody touches costs nothing
 * until its TTL expires.
 *
 * <h2>Failure behaviour</h2>
 * On any Redis error the policy's {@link RateLimitPolicy.FailMode} decides, and either way the
 * degradation is counted in {@code nexora_ratelimit_fail_mode_total} so an operator can see that
 * limits are not currently being enforced ({@code adr/0003}).
 */
@Component
public class RedisRateLimiter implements RateLimiter {

    private static final Logger log = LoggerFactory.getLogger(RedisRateLimiter.class);
    private static final String KEY_PREFIX = "nexora:v1:rl:";

    /**
     * Returns {@code [allowed, remaining, retryAfterMillis]}.
     *
     * <p>{@code KEYS[1]} bucket key.
     * {@code ARGV}: capacity, refill tokens, window millis, cost, now millis, ttl seconds.
     */
    private static final String TOKEN_BUCKET_LUA = """
            local key        = KEYS[1]
            local capacity   = tonumber(ARGV[1])
            local refill     = tonumber(ARGV[2])
            local windowMs   = tonumber(ARGV[3])
            local cost       = tonumber(ARGV[4])
            local now        = tonumber(ARGV[5])
            local ttl        = tonumber(ARGV[6])

            local bucket     = redis.call('HMGET', key, 'tokens', 'ts')
            local tokens     = tonumber(bucket[1])
            local lastRefill = tonumber(bucket[2])

            if tokens == nil then
              tokens = capacity
              lastRefill = now
            end

            -- Lazy refill: add whatever has accrued since we last looked.
            local elapsed = now - lastRefill
            if elapsed > 0 then
              local accrued = (elapsed / windowMs) * refill
              tokens = math.min(capacity, tokens + accrued)
              lastRefill = now
            end

            local allowed = 0
            local retryAfterMs = 0

            if tokens >= cost then
              tokens = tokens - cost
              allowed = 1
            else
              -- Time until the bucket holds `cost` tokens.
              local deficit = cost - tokens
              retryAfterMs = math.ceil((deficit / refill) * windowMs)
            end

            redis.call('HMSET', key, 'tokens', tokens, 'ts', lastRefill)
            redis.call('EXPIRE', key, ttl)

            return { allowed, math.floor(tokens), retryAfterMs }
            """;

    private static final String REFUND_LUA = """
            local key      = KEYS[1]
            local capacity = tonumber(ARGV[1])
            local cost     = tonumber(ARGV[2])
            local tokens   = tonumber(redis.call('HGET', key, 'tokens'))
            if tokens ~= nil then
              redis.call('HSET', key, 'tokens', math.min(capacity, tokens + cost))
            end
            return 1
            """;

    private final StringRedisTemplate redis;
    private final Clock clock;
    private final MeterRegistry meterRegistry;
    private final RedisScript<List<Long>> tokenBucketScript;
    private final RedisScript<Long> refundScript;

    @SuppressWarnings("unchecked")
    public RedisRateLimiter(StringRedisTemplate redis, Clock clock, MeterRegistry meterRegistry) {
        this.redis = redis;
        this.clock = clock;
        this.meterRegistry = meterRegistry;
        // Redis returns a Lua table as a List; the element type is erased on the wire, so the cast is
        // unavoidable and is contained to this one line.
        this.tokenBucketScript =
                new DefaultRedisScript<>(TOKEN_BUCKET_LUA, (Class<List<Long>>) (Class<?>) List.class);
        this.refundScript = new DefaultRedisScript<>(REFUND_LUA, Long.class);
    }

    @Override
    public Decision tryConsume(RateLimitPolicy policy, String key, long cost) {
        String redisKey = KEY_PREFIX + policy.name() + ":" + key;
        long nowMillis = clock.millis();
        long ttlSeconds = Math.max(60, policy.window().toSeconds() * 2);

        try {
            List<Long> result = redis.execute(
                    tokenBucketScript,
                    List.of(redisKey),
                    String.valueOf(policy.capacity()),
                    String.valueOf(policy.refill()),
                    String.valueOf(policy.window().toMillis()),
                    String.valueOf(cost),
                    String.valueOf(nowMillis),
                    String.valueOf(ttlSeconds));

            if (result == null || result.size() < 3) {
                return degrade(policy, "unexpected script result");
            }

            boolean allowed = result.get(0) != null && result.get(0) == 1L;
            long remaining = result.get(1) == null ? 0 : result.get(1);
            Duration retryAfter = Duration.ofMillis(result.get(2) == null ? 0 : result.get(2));

            meterRegistry.counter("nexora_ratelimit_decisions_total",
                    "scope", policy.name(),
                    "outcome", allowed ? "ALLOWED" : "DENIED").increment();

            return allowed
                    ? Decision.allowed(remaining, retryAfter)
                    : Decision.denied(retryAfter);

        } catch (RuntimeException e) {
            return degrade(policy, e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    @Override
    public void refund(RateLimitPolicy policy, String key, long cost) {
        String redisKey = KEY_PREFIX + policy.name() + ":" + key;
        try {
            redis.execute(refundScript, List.of(redisKey),
                    String.valueOf(policy.capacity()), String.valueOf(cost));
        } catch (RuntimeException e) {
            // A lost refund only means the actor keeps a slightly smaller budget for the window.
            // Not worth failing the request that is already succeeding.
            log.debug("Rate limit refund failed for {}: {}", policy.name(), e.getMessage());
        }
    }

    @Override
    public void reset(RateLimitPolicy policy, String key) {
        try {
            redis.delete(KEY_PREFIX + policy.name() + ":" + key);
        } catch (RuntimeException e) {
            log.debug("Rate limit reset failed for {}: {}", policy.name(), e.getMessage());
        }
    }

    /**
     * Applies the policy's fail mode and makes the degradation loudly visible.
     *
     * <p>Logged at <b>error</b> for a fail-closed policy, because "nobody can sign in" needs a page,
     * and at warn for fail-open, because "limits are not being enforced" needs attention but not a
     * page.
     */
    private Decision degrade(RateLimitPolicy policy, String reason) {
        meterRegistry.counter("nexora_ratelimit_fail_mode_total",
                "scope", policy.name(),
                "mode", policy.failMode().name()).increment();

        if (policy.failMode() == RateLimitPolicy.FailMode.CLOSED) {
            log.error("Rate limiter '{}' unavailable and fails CLOSED - rejecting. Cause: {}",
                    policy.name(), reason);
            return Decision.degradedDeny(Duration.ofSeconds(30));
        }

        log.warn("Rate limiter '{}' unavailable and fails OPEN - allowing unlimited traffic "
                + "on this policy. Cause: {}", policy.name(), reason);
        return Decision.degradedAllow();
    }
}
