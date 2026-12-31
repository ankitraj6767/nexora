package com.nexora.feed.infrastructure;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.feed.domain.RankedHomeSessionState;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Repository;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Acknowledged, bounded continuation state, deliberately separate from the fail-soft projection cache.
 * One owner record is compared and replaced atomically, including session pruning, retirement, and
 * immutable page successors. Nothing is returned as confirmed until the store acknowledges it.
 */
@Repository
public class RankedHomeContinuationStore {
    static final int MAX_VALUE_BYTES = 512 * 1024;

    private static final DefaultRedisScript<Long> REPLACE = new DefaultRedisScript<>("""
            local current = redis.call('GET', KEYS[1])
            if ARGV[1] == '0' then
                if current then return 0 end
            elseif current ~= ARGV[2] then
                return 0
            end
            redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4])
            return 1
            """, Long.class);

    private final StringRedisTemplate redis;
    private final ObjectMapper mapper;

    public RankedHomeContinuationStore(StringRedisTemplate redis, ObjectMapper mapper) {
        this.redis = redis;
        this.mapper = mapper;
    }

    public record Loaded(String raw, RankedHomeSessionState state) { }

    public Loaded read(UUID owner) {
        try {
            String raw = redis.opsForValue().get(key(owner));
            if (raw == null) {
                return new Loaded(null, RankedHomeSessionState.empty());
            }
            if (raw.getBytes(StandardCharsets.UTF_8).length > MAX_VALUE_BYTES) {
                throw new IllegalArgumentException("Ranked HOME state too large.");
            }
            return new Loaded(raw, mapper.readValue(raw, RankedHomeSessionState.class));
        } catch (Exception e) {
            // Do not log state, identifiers or tokens; an unavailable store is not an empty feed.
            throw unavailable();
        }
    }

    public boolean replace(UUID owner, Loaded expected, RankedHomeSessionState next, Instant now) {
        try {
            String encoded = mapper.writeValueAsString(next);
            if (encoded.getBytes(StandardCharsets.UTF_8).length > MAX_VALUE_BYTES) {
                throw new IllegalArgumentException("Ranked HOME state too large.");
            }
            long millis = Duration.between(now, next.latestExpiry()).toMillis();
            if (millis <= 0) {
                throw new IllegalArgumentException("Expired ranked HOME state.");
            }
            String previous = expected.raw();
            Long result = redis.execute(REPLACE, List.of(key(owner)), previous == null ? "0" : "1",
                    previous == null ? "" : previous, encoded, Long.toString(millis));
            if (Long.valueOf(1).equals(result)) {
                return true;
            }
            if (Long.valueOf(0).equals(result)) {
                return false;
            }
            throw unavailable();
        } catch (Exception e) {
            throw unavailable();
        }
    }

    private static String key(UUID owner) {
        return "nexora:v1:ranked-home:" + owner;
    }

    private static NexoraException unavailable() {
        return new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
    }
}
