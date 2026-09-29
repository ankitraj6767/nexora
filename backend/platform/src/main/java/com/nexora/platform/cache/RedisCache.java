package com.nexora.platform.cache;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.Cursor;
import org.springframework.data.redis.core.ScanOptions;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * Redis-backed {@link CachePort}, values serialised as JSON.
 *
 * <h2>Why JSON and not Java serialisation</h2>
 * Java serialisation over a shared Redis is a remote code execution primitive: anything that can write
 * a key can choose the class that gets instantiated on read. JSON into a caller-declared type has no
 * such property — the type is fixed by the reading code, not by the stored bytes. This is worth stating
 * because Spring's default {@code RedisTemplate} uses JDK serialisation and switching to it would look
 * like a performance tweak.
 *
 * <h2>Version prefix</h2>
 * Every key carries {@code nexora:v1:c:}. When a cached projection's shape changes incompatibly, the
 * prefix is bumped and the old generation ages out on its own TTL, which is a deploy with no
 * coordination rather than a flush that briefly puts the whole read load on the database.
 *
 * <h2>Failure behaviour</h2>
 * Reads and writes degrade silently and are counted in {@code nexora_cache_degraded_total}. Evictions
 * throw — see {@link CachePort} for why that asymmetry exists.
 */
public class RedisCache implements CachePort {

    private static final Logger log = LoggerFactory.getLogger(RedisCache.class);

    /** Bump the {@code v1} when a cached projection changes shape incompatibly. */
    private static final String INSTANCE_PREFIX = "nexora:v1:c:";

    /**
     * Marks a cached absence.
     *
     * <p>A single NUL character, which Jackson never emits for any value — so it cannot be confused
     * with a legitimately cached string, and an old entry written before absence caching existed
     * deserialises normally rather than being read as absent.
     */
    private static final String ABSENT_SENTINEL = "\u0000";

    /** Cap on a single cached value. A larger value belongs in the database, not in front of it. */
    private static final int MAX_VALUE_BYTES = 512 * 1024;

    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;
    private final MeterRegistry meterRegistry;

    public RedisCache(StringRedisTemplate redis, ObjectMapper objectMapper, MeterRegistry meterRegistry) {
        this.redis = redis;
        this.objectMapper = objectMapper;
        this.meterRegistry = meterRegistry;
    }

    // ------------------------------------------------------------------ reads

    @Override
    public <T> Optional<T> get(CacheNamespace namespace, CacheKey key, Class<T> type) {
        return read(namespace, key, raw -> objectMapper.readValue(raw, type));
    }

    @Override
    public <T> Optional<T> get(CacheNamespace namespace, CacheKey key, TypeReference<T> type) {
        return read(namespace, key, raw -> objectMapper.readValue(raw, type));
    }

    /**
     * One {@code MGET} for the whole batch, counted per key in {@code nexora_cache_operations_total} so a
     * batch read shows up in the hit ratio exactly as {@link #getOrLoad} does.
     */
    @Override
    public <T> Map<CacheKey, T> getAll(CacheNamespace namespace, Collection<CacheKey> keys, Class<T> type) {
        if (keys == null || keys.isEmpty()) {
            return Map.of();
        }
        List<CacheKey> ordered = List.copyOf(new LinkedHashSet<>(keys));
        List<String> wireKeys = new ArrayList<>(ordered.size());
        for (CacheKey key : ordered) {
            wireKeys.add(CacheKey.compose(INSTANCE_PREFIX, namespace, key));
        }
        List<String> raws;
        try {
            raws = redis.opsForValue().multiGet(wireKeys);
        } catch (RuntimeException e) {
            degraded(namespace, "get", e);
            return Map.of();
        }
        if (raws == null || raws.size() != ordered.size()) {
            // Only returned inside a pipeline or transaction, which this class never opens. Treated as an
            // outage rather than trusted, because a short list would mis-assign values to keys.
            count(namespace, "MISS", ordered.size());
            return Map.of();
        }
        Map<CacheKey, T> found = new LinkedHashMap<>();
        long misses = 0;
        for (int i = 0; i < ordered.size(); i++) {
            String raw = raws.get(i);
            if (raw == null || ABSENT_SENTINEL.equals(raw)) {
                misses++;
                continue;
            }
            try {
                T value = objectMapper.readValue(raw, type);
                if (value == null) {
                    misses++;
                    continue;
                }
                found.put(ordered.get(i), value);
            } catch (Exception e) {
                log.warn("Cache value in namespace {} could not be deserialised, treating as a miss: {}",
                        namespace, e.getMessage());
                count(namespace, "UNREADABLE", 1);
            }
        }
        count(namespace, "HIT", found.size());
        count(namespace, "MISS", misses);
        return found;
    }

    @Override
    public <T> Optional<T> getOrLoad(CacheNamespace namespace,
                                     CacheKey key,
                                     Class<T> type,
                                     Supplier<Optional<T>> loader) {
        return loadThrough(namespace, key, loader, () -> get(namespace, key, type));
    }

    @Override
    public <T> Optional<T> getOrLoad(CacheNamespace namespace,
                                     CacheKey key,
                                     TypeReference<T> type,
                                     Supplier<Optional<T>> loader) {
        return loadThrough(namespace, key, loader, () -> get(namespace, key, type));
    }

    /**
     * The read-through path, shared by both {@code getOrLoad} overloads.
     *
     * <p>Structured so the loader is invoked outside any Redis interaction. A loader that runs a query
     * while holding a pooled connection would make a slow database exhaust the Redis pool, which turns a
     * degraded dependency into an outage of the thing that was supposed to protect against it.
     */
    private <T> Optional<T> loadThrough(CacheNamespace namespace,
                                        CacheKey key,
                                        Supplier<Optional<T>> loader,
                                        Supplier<Optional<T>> cacheRead) {
        String wireKey = CacheKey.compose(INSTANCE_PREFIX, namespace, key);

        // An absence hit has to be checked before the typed read, because the sentinel is not valid
        // JSON for the caller's type and would otherwise be counted as a deserialisation miss and
        // reloaded — defeating the point of caching it.
        Optional<Boolean> absent = readAbsence(namespace, wireKey);
        if (absent.isPresent() && absent.get()) {
            count(namespace, "ABSENT_HIT");
            return Optional.empty();
        }

        Optional<T> cached = cacheRead.get();
        if (cached.isPresent()) {
            count(namespace, "HIT");
            return cached;
        }

        count(namespace, "MISS");
        Optional<T> loaded = loader.get();

        if (loaded.isPresent()) {
            put(namespace, key, loaded.get());
        } else if (namespace.cachesAbsence()) {
            writeRaw(namespace, key, ABSENT_SENTINEL);
        }
        return loaded;
    }

    /**
     * Returns {@code Optional.of(true)} when the key holds the absence sentinel, {@code Optional.of(false)}
     * when it holds something else, and empty when there is nothing there or Redis is unreachable.
     */
    private Optional<Boolean> readAbsence(CacheNamespace namespace, String wireKey) {
        if (!namespace.cachesAbsence()) {
            return Optional.empty();
        }
        try {
            String raw = redis.opsForValue().get(wireKey);
            return raw == null ? Optional.empty() : Optional.of(ABSENT_SENTINEL.equals(raw));
        } catch (RuntimeException e) {
            degraded(namespace, "get", e);
            return Optional.empty();
        }
    }

    private <T> Optional<T> read(CacheNamespace namespace, CacheKey key, JsonReader<T> reader) {
        String wireKey = CacheKey.compose(INSTANCE_PREFIX, namespace, key);
        String raw;
        try {
            raw = redis.opsForValue().get(wireKey);
        } catch (RuntimeException e) {
            degraded(namespace, "get", e);
            return Optional.empty();
        }
        if (raw == null || ABSENT_SENTINEL.equals(raw)) {
            return Optional.empty();
        }
        try {
            return Optional.ofNullable(reader.read(raw));
        } catch (Exception e) {
            // A shape change that was deployed without bumping the prefix. Treated as a miss so the
            // request still succeeds, and logged at warn because it means the whole namespace is
            // currently missing on every read.
            log.warn("Cache value in namespace {} could not be deserialised, treating as a miss: {}",
                    namespace, e.getMessage());
            count(namespace, "UNREADABLE");
            return Optional.empty();
        }
    }

    // ------------------------------------------------------------------ writes

    @Override
    public <T> void put(CacheNamespace namespace, CacheKey key, T value) {
        String json;
        try {
            json = objectMapper.writeValueAsString(value);
        } catch (Exception e) {
            // Not cacheable. A defect in the value type, not in the request, so the request continues.
            log.warn("Value for namespace {} could not be serialised, not caching: {}",
                    namespace, e.getMessage());
            return;
        }
        if (json.length() > MAX_VALUE_BYTES) {
            log.warn("Value for namespace {} is {} bytes, over the {} byte cache ceiling — not caching",
                    namespace, json.length(), MAX_VALUE_BYTES);
            count(namespace, "OVERSIZE");
            return;
        }
        writeRaw(namespace, key, json);
    }

    private void writeRaw(CacheNamespace namespace, CacheKey key, String raw) {
        Duration ttl = namespace.ttlWithJitter(key.jitterHash());
        try {
            redis.opsForValue().set(CacheKey.compose(INSTANCE_PREFIX, namespace, key), raw, ttl);
        } catch (RuntimeException e) {
            degraded(namespace, "put", e);
        }
    }

    // ------------------------------------------------------------------ evictions

    @Override
    public void evict(CacheNamespace namespace, CacheKey key) {
        try {
            redis.delete(CacheKey.compose(INSTANCE_PREFIX, namespace, key));
        } catch (RuntimeException e) {
            // Deliberately not counted as a degradation and swallowed. See CachePort's javadoc: the
            // caller is expected to fail the change rather than proceed with a stale entry live.
            throw new CacheEvictionFailedException(
                    "Could not evict " + namespace + "/" + key + " — the stale value is still being served",
                    e);
        }
    }

    @Override
    public void evictAll(CacheNamespace namespace, Iterable<CacheKey> keys) {
        List<String> wireKeys = new ArrayList<>();
        for (CacheKey key : keys) {
            wireKeys.add(CacheKey.compose(INSTANCE_PREFIX, namespace, key));
        }
        if (wireKeys.isEmpty()) {
            return;
        }
        try {
            // One DEL with several keys, so a partial success is not possible.
            redis.delete(wireKeys);
        } catch (RuntimeException e) {
            throw new CacheEvictionFailedException(
                    "Could not evict " + wireKeys.size() + " keys from " + namespace, e);
        }
    }

    @Override
    public void evictNamespace(CacheNamespace namespace) {
        ScanOptions options = ScanOptions.scanOptions()
                .match(CacheKey.namespaceScanPattern(INSTANCE_PREFIX, namespace))
                .count(500)
                .build();
        long removed = 0;
        // SCAN, never KEYS: KEYS is O(keyspace) in a single blocking command, so on a warm cache it
        // stalls every other Redis user — including the rate limiter, which fails closed on login.
        try (Cursor<String> cursor = redis.scan(options)) {
            List<String> batch = new ArrayList<>(500);
            while (cursor.hasNext()) {
                batch.add(cursor.next());
                if (batch.size() == 500) {
                    removed += deleteBatch(batch);
                    batch.clear();
                }
            }
            if (!batch.isEmpty()) {
                removed += deleteBatch(batch);
            }
        } catch (RuntimeException e) {
            throw new CacheEvictionFailedException("Namespace scan for " + namespace + " failed", e);
        }
        log.info("Evicted {} keys from cache namespace {}", removed, namespace);
    }

    private long deleteBatch(List<String> batch) {
        Long count = redis.delete(batch);
        return count == null ? 0 : count;
    }

    // ------------------------------------------------------------------ telemetry

    private void count(CacheNamespace namespace, String outcome) {
        count(namespace, outcome, 1);
    }

    private void count(CacheNamespace namespace, String outcome, long amount) {
        if (amount <= 0) {
            return;
        }
        meterRegistry.counter("nexora_cache_operations_total",
                "namespace", namespace.name(),
                "outcome", outcome).increment(amount);
    }

    /**
     * Records a cache outage.
     *
     * <p>Warn and not error: the request is still going to succeed. What an operator needs to see is the
     * hit ratio collapsing, which the counter shows, rather than one line per request.
     */
    private void degraded(CacheNamespace namespace, String operation, RuntimeException e) {
        meterRegistry.counter("nexora_cache_degraded_total",
                "namespace", namespace.name(),
                "operation", operation).increment();
        log.warn("Cache {} failed for namespace {}, falling through to the source of truth: {}",
                operation, namespace, e.getMessage());
    }

    /** Lets both {@code readValue} overloads share {@link #read}. */
    @FunctionalInterface
    private interface JsonReader<T> {
        T read(String raw) throws Exception;
    }
}
