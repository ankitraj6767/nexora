package com.nexora.platform.cache;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Clock;

/**
 * Chooses the {@link CachePort} implementation.
 *
 * <h2>Redis is the default, and an unconfigured deployment does not silently get the other one</h2>
 * {@code nexora.cache.provider} defaults to {@code redis}. Selecting {@code memory} is an explicit
 * choice, and it logs at warn on every boot, because an in-process cache behind more than one instance
 * is not a cache — each instance holds its own copy with its own TTL and its own idea of what has been
 * evicted. That is fine for a unit test and wrong for anything with a load balancer in front of it, and
 * the failure it produces is a privacy change appearing to take effect on one instance and not another.
 */
@Configuration
public class CacheConfiguration {

    private static final Logger log = LoggerFactory.getLogger(CacheConfiguration.class);

    @Bean
    @ConditionalOnProperty(name = "nexora.cache.provider", havingValue = "redis", matchIfMissing = true)
    public CachePort redisCachePort(StringRedisTemplate redis,
                                    ObjectMapper objectMapper,
                                    MeterRegistry meterRegistry) {
        log.info("Cache: redis (reads fail open, evictions fail loud)");
        return new RedisCache(redis, objectMapper, meterRegistry);
    }

    @Bean
    @ConditionalOnProperty(name = "nexora.cache.provider", havingValue = "memory")
    public CachePort inMemoryCachePort(ObjectMapper objectMapper, Clock clock) {
        log.warn("Cache: in-memory. Correct for a single process only — with more than one instance "
                + "each holds its own copy and an eviction on one does not reach the others.");
        return new InMemoryCache(objectMapper, clock);
    }
}
