package com.nexora.platform.idempotency;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.data.redis.core.script.RedisScript;

import java.time.Duration;
import java.util.List;

/**
 * Redis-backed {@link IdempotencyStore}, with the reserve decision made atomically in Lua.
 *
 * <h2>Why Lua and not GET-then-SETNX</h2>
 * The same reason {@code RedisRateLimiter} uses it, but with a worse failure. A read followed by a
 * conditional write is a race, and here the losing side of the race is <em>both</em> requests deciding
 * they may proceed — which executes the side effect twice. That is the exact event this class exists to
 * prevent, so the decision has to be one round trip that Redis evaluates without interleaving.
 *
 * <h2>The record's shape</h2>
 * A hash with three fields: {@code state} ({@code progress} or {@code done}), {@code fp} (the request
 * fingerprint) and {@code body} (the stored response, only when done). The fingerprint is written at
 * reservation time rather than at completion, so a mismatch is detected on the second request even if the
 * first has not finished — otherwise two concurrent requests with the same key and different bodies would
 * both be told "in progress" and the client would learn nothing about its own bug.
 *
 * <h2>Two TTLs</h2>
 * An in-progress reservation gets a short TTL and a completed one a long TTL. The short one bounds the
 * damage from a process that dies mid-operation: without it the key stays claimed for the full retention
 * window and every retry is refused. The long one is the actual replay window a client can rely on.
 */
public class RedisIdempotencyStore implements IdempotencyStore {

    private static final Logger log = LoggerFactory.getLogger(RedisIdempotencyStore.class);

    /**
     * How long a claimed-but-unfinished reservation survives.
     *
     * <p>Must comfortably exceed the slowest operation this guards, or a slow request would have its own
     * reservation expire underneath it and a concurrent retry would execute alongside it. Sixty seconds
     * against a request timeout well below that.
     */
    private static final Duration IN_PROGRESS_TTL = Duration.ofSeconds(60);

    /**
     * How long a completed response is replayable.
     *
     * <p>Twenty-four hours. Long enough that a mobile client which lost connectivity mid-request and
     * retried the next morning is not charged twice; short enough that this is not a second copy of the
     * response history.
     */
    private static final Duration COMPLETED_TTL = Duration.ofHours(24);

    /**
     * Returns {@code {code, body}} where code is 0 proceed, 1 replay, 2 in-progress, 3 mismatch.
     *
     * <p>{@code KEYS[1]} the scope key. {@code ARGV}: fingerprint, in-progress TTL seconds.
     */
    private static final String RESERVE_LUA = """
            local key         = KEYS[1]
            local fingerprint = ARGV[1]
            local ttl         = tonumber(ARGV[2])

            local existing = redis.call('HMGET', key, 'state', 'fp', 'body')
            local state = existing[1]
            local storedFp = existing[2]
            local body = existing[3]

            if state == false or state == nil then
              -- Nothing there: claim it, recording the fingerprint now so a concurrent request with a
              -- different body is told MISMATCH rather than IN_PROGRESS.
              redis.call('HMSET', key, 'state', 'progress', 'fp', fingerprint)
              redis.call('EXPIRE', key, ttl)
              return { 0, '' }
            end

            if storedFp ~= fingerprint then
              return { 3, '' }
            end

            if state == 'done' then
              return { 1, body or '' }
            end

            return { 2, '' }
            """;

    private final StringRedisTemplate redis;
    private final MeterRegistry meterRegistry;
    private final RedisScript<List<Object>> reserveScript;

    @SuppressWarnings("unchecked")
    public RedisIdempotencyStore(StringRedisTemplate redis, MeterRegistry meterRegistry) {
        this.redis = redis;
        this.meterRegistry = meterRegistry;
        // Redis returns a Lua table as a List with erased element types, so the cast is unavoidable and
        // is contained to this line — the same compromise RedisRateLimiter documents.
        this.reserveScript =
                new DefaultRedisScript<>(RESERVE_LUA, (Class<List<Object>>) (Class<?>) List.class);
    }

    @Override
    public Reservation reserve(IdempotencyScope scope, String fingerprint) {
        if (fingerprint == null || fingerprint.isBlank()) {
            throw new IllegalArgumentException("fingerprint is required");
        }
        List<Object> result;
        try {
            result = redis.execute(reserveScript,
                    List.of(scope.storageKey()),
                    fingerprint,
                    String.valueOf(IN_PROGRESS_TTL.toSeconds()));
        } catch (RuntimeException e) {
            // FAIL CLOSED. Proceeding here would execute the side effect with no protection, during
            // exactly the kind of incident that produces retries in the first place.
            count("unavailable");
            log.error("Idempotency store unavailable; refusing the operation rather than risking a "
                    + "duplicate side effect. Cause: {}", e.getMessage());
            throw new StoreUnavailableException("The idempotency store is unavailable", e);
        }

        if (result == null || result.size() < 2 || result.get(0) == null) {
            count("unavailable");
            throw new StoreUnavailableException("The idempotency store returned an unusable result", null);
        }

        long code = ((Number) result.get(0)).longValue();
        String body = String.valueOf(result.get(1));

        return switch ((int) code) {
            case 0 -> {
                count("proceed");
                yield Reservation.proceed();
            }
            case 1 -> {
                count("replay");
                yield Reservation.replay(body);
            }
            case 2 -> {
                count("in-progress");
                yield Reservation.inProgress();
            }
            case 3 -> {
                count("mismatch");
                log.warn("Idempotency key reused with a different request for {}", scope);
                yield Reservation.mismatch();
            }
            default -> {
                count("unavailable");
                throw new StoreUnavailableException(
                        "The idempotency store returned an unknown code " + code, null);
            }
        };
    }

    @Override
    public void complete(IdempotencyScope scope, String responseBody) {
        String body = responseBody == null ? "" : responseBody;
        try {
            redis.opsForHash().putAll(scope.storageKey(),
                    java.util.Map.of("state", "done", "body", body));
            redis.expire(scope.storageKey(), COMPLETED_TTL);
        } catch (RuntimeException e) {
            // Swallowed deliberately. The operation already happened; failing the request now would tell
            // the client it did not, which is the one answer certain to be wrong. The cost is that a
            // retry re-executes — which is the behaviour without any of this, so nothing is made worse.
            count("complete-failed");
            log.warn("Could not record the idempotent response for {}. A retry will re-execute. Cause: {}",
                    scope, e.getMessage());
        }
    }

    @Override
    public void abandon(IdempotencyScope scope) {
        try {
            redis.delete(scope.storageKey());
        } catch (RuntimeException e) {
            // The in-progress TTL is the backstop: the reservation clears itself within 60 seconds.
            count("abandon-failed");
            log.warn("Could not release the idempotency reservation for {}; it expires in {}. Cause: {}",
                    scope, IN_PROGRESS_TTL, e.getMessage());
        }
    }

    private void count(String outcome) {
        meterRegistry.counter("nexora_idempotency_total", "outcome", outcome).increment();
    }
}
