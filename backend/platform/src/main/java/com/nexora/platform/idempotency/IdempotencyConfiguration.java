package com.nexora.platform.idempotency;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Clock;

/**
 * Chooses the {@link IdempotencyStore} implementation.
 *
 * <p>Redis is the default. Choosing {@code memory} is explicit and warns on every boot, because an
 * in-process store behind more than one replica silently provides no guarantee — a retry routed to the
 * other instance executes, and the symptom is a duplicate side effect rather than an error anybody sees.
 */
@Configuration
public class IdempotencyConfiguration {

    private static final Logger log = LoggerFactory.getLogger(IdempotencyConfiguration.class);

    @Bean
    @ConditionalOnProperty(name = "nexora.idempotency.provider", havingValue = "redis",
            matchIfMissing = true)
    public IdempotencyStore redisIdempotencyStore(StringRedisTemplate redis,
                                                 MeterRegistry meterRegistry) {
        log.info("Idempotency: redis (fails closed — an outage refuses the operation)");
        return new RedisIdempotencyStore(redis, meterRegistry);
    }

    @Bean
    @ConditionalOnProperty(name = "nexora.idempotency.provider", havingValue = "memory")
    public IdempotencyStore inMemoryIdempotencyStore(Clock clock) {
        log.warn("Idempotency: in-memory. This guarantees nothing with more than one replica — a retry "
                + "that lands on another instance will execute the operation again.");
        return new InMemoryIdempotencyStore(clock);
    }
}
