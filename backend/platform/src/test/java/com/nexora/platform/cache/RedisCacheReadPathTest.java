package com.nexora.platform.cache;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

/**
 * {@link RedisCache}'s read path against a mocked template: the batch read's metrics, and fail-open reads next to
 * fail-loud evictions when Redis is unreachable.
 */
@DisplayName("cache: RedisCache read path and failure behaviour")
class RedisCacheReadPathTest {

    private static final UUID A = UUID.fromString("018f5b7c-0000-7000-8000-00000000000a");
    private static final UUID B = UUID.fromString("018f5b7c-0000-7000-8000-00000000000b");

    private final StringRedisTemplate redis = Mockito.mock(StringRedisTemplate.class);
    @SuppressWarnings("unchecked")
    private final ValueOperations<String, String> values = Mockito.mock(ValueOperations.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final RedisCache cache = new RedisCache(redis, new ObjectMapper(), meters);

    RedisCacheReadPathTest() {
        when(redis.opsForValue()).thenReturn(values);
    }

    private double count(CacheNamespace namespace, String outcome) {
        var counter = meters.find("nexora_cache_operations_total")
                .tag("namespace", namespace.name()).tag("outcome", outcome).counter();
        return counter == null ? 0 : counter.count();
    }

    @Test
    void getAllReadsTheBatchInOneMgetAndCountsHitsAndMisses() {
        when(values.multiGet(List.of("nexora:v1:c:prof:" + A, "nexora:v1:c:prof:" + B)))
                .thenReturn(Arrays.asList("\"Asha\"", null));

        Map<CacheKey, String> found = cache.getAll(CacheNamespace.PROFILE,
                List.of(CacheKey.of(A), CacheKey.of(B)), String.class);

        assertThat(found).containsOnly(Map.entry(CacheKey.of(A), "Asha"));
        assertThat(count(CacheNamespace.PROFILE, "HIT")).isEqualTo(1);
        assertThat(count(CacheNamespace.PROFILE, "MISS")).isEqualTo(1);
    }

    @Test
    void getAllFailsOpenWhenRedisIsDown() {
        when(values.multiGet(anyList())).thenThrow(new RedisConnectionFailureException("down"));

        assertThat(cache.getAll(CacheNamespace.PROFILE, List.of(CacheKey.of(A)), String.class)).isEmpty();
        assertThat(meters.find("nexora_cache_degraded_total").tag("operation", "get").counter())
                .isNotNull();
    }

    @Test
    void getOrLoadFallsThroughToTheLoaderWhenRedisIsDown() {
        when(values.get(anyString())).thenThrow(new RedisConnectionFailureException("down"));
        AtomicInteger loads = new AtomicInteger();

        Optional<Long> value = cache.getOrLoad(CacheNamespace.UNREAD_COUNT,
                UnreadCounts.key(UnreadCounts.NOTIFICATIONS, A), Long.class,
                () -> {
                    loads.incrementAndGet();
                    return Optional.of(4L);
                });

        // The read failed open: the answer came from the source of truth and the request succeeded.
        assertThat(value).contains(4L);
        assertThat(loads).hasValue(1);
    }

    @Test
    void evictionsFailLoudWhenRedisIsDown() {
        when(redis.delete(anyList())).thenThrow(new RedisConnectionFailureException("down"));

        assertThatThrownBy(() -> cache.evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(A))))
                .isInstanceOf(CachePort.CacheEvictionFailedException.class);
    }
}
