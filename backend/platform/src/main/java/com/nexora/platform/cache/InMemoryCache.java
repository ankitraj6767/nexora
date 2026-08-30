package com.nexora.platform.cache;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * A bounded in-process {@link CachePort}, used when Redis is not configured and by unit tests.
 *
 * <h2>Why this exists at all</h2>
 * Two reasons, and neither is "to avoid running Redis in development" — {@code docker compose} already
 * runs it.
 *
 * <p>The first is that {@link CachePort}'s contract has parts a Redis test cannot pin cheaply: that a
 * loader is called exactly once on a miss and not at all on a hit, that an absence is remembered only
 * for namespaces that opt in, that a TTL actually expires. Against a real Redis the last one needs a
 * sleep, and {@code docs/testing/TEST_STRATEGY.md} forbids tests that sleep. Here the clock is injected,
 * so expiry is tested by moving it.
 *
 * <p>The second is that it makes the degraded path honest. Every caller has to work correctly with a
 * cache that forgets things immediately and holds nothing across processes, and this is that cache.
 *
 * <h2>Why it is bounded and serialises</h2>
 * It stores JSON, not object references. A cache handing back the same mutable instance to two callers
 * is a correctness difference from the Redis implementation, and the sort that shows up only in
 * production. The LRU bound exists because an unbounded process-lifetime map keyed by account id is a
 * memory leak that takes weeks to surface.
 */
public class InMemoryCache implements CachePort {

    private static final String ABSENT_SENTINEL = "\u0000";
    private static final int MAX_ENTRIES = 10_000;

    private final ObjectMapper objectMapper;
    private final Clock clock;

    /** Access-ordered, so eviction drops the least recently *read* rather than the oldest written. */
    private final Map<String, Entry> entries = Collections.synchronizedMap(
            new LinkedHashMap<>(256, 0.75f, true) {
                private static final long serialVersionUID = 1L;

                @Override
                protected boolean removeEldestEntry(Map.Entry<String, Entry> eldest) {
                    return size() > MAX_ENTRIES;
                }
            });

    public InMemoryCache(ObjectMapper objectMapper, Clock clock) {
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    @Override
    public <T> Optional<T> get(CacheNamespace namespace, CacheKey key, Class<T> type) {
        return read(namespace, key, raw -> objectMapper.readValue(raw, type));
    }

    @Override
    public <T> Optional<T> get(CacheNamespace namespace, CacheKey key, TypeReference<T> type) {
        return read(namespace, key, raw -> objectMapper.readValue(raw, type));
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

    private <T> Optional<T> loadThrough(CacheNamespace namespace,
                                        CacheKey key,
                                        Supplier<Optional<T>> loader,
                                        Supplier<Optional<T>> cacheRead) {
        if (namespace.cachesAbsence()) {
            Entry entry = live(compose(namespace, key));
            if (entry != null && ABSENT_SENTINEL.equals(entry.json())) {
                return Optional.empty();
            }
        }
        Optional<T> cached = cacheRead.get();
        if (cached.isPresent()) {
            return cached;
        }
        Optional<T> loaded = loader.get();
        if (loaded.isPresent()) {
            put(namespace, key, loaded.get());
        } else if (namespace.cachesAbsence()) {
            store(namespace, key, ABSENT_SENTINEL);
        }
        return loaded;
    }

    private <T> Optional<T> read(CacheNamespace namespace, CacheKey key, JsonReader<T> reader) {
        Entry entry = live(compose(namespace, key));
        if (entry == null || ABSENT_SENTINEL.equals(entry.json())) {
            return Optional.empty();
        }
        try {
            return Optional.ofNullable(reader.read(entry.json()));
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    @Override
    public <T> void put(CacheNamespace namespace, CacheKey key, T value) {
        try {
            store(namespace, key, objectMapper.writeValueAsString(value));
        } catch (Exception e) {
            // Matches RedisCache: an unserialisable value is not cached and does not fail the caller.
        }
    }

    private void store(CacheNamespace namespace, CacheKey key, String json) {
        Duration ttl = namespace.ttlWithJitter(key.jitterHash());
        entries.put(compose(namespace, key), new Entry(json, clock.instant().plus(ttl)));
    }

    @Override
    public void evict(CacheNamespace namespace, CacheKey key) {
        entries.remove(compose(namespace, key));
    }

    @Override
    public void evictAll(CacheNamespace namespace, Iterable<CacheKey> keys) {
        for (CacheKey key : keys) {
            entries.remove(compose(namespace, key));
        }
    }

    @Override
    public void evictNamespace(CacheNamespace namespace) {
        String prefix = namespace.prefix() + ":";
        synchronized (entries) {
            List<String> doomed = new ArrayList<>();
            for (String candidate : entries.keySet()) {
                if (candidate.startsWith(prefix)) {
                    doomed.add(candidate);
                }
            }
            doomed.forEach(entries::remove);
        }
    }

    /** Returns the entry only if it has not expired, removing it if it has. */
    private Entry live(String wireKey) {
        Entry entry = entries.get(wireKey);
        if (entry == null) {
            return null;
        }
        if (!entry.expiresAt().isAfter(clock.instant())) {
            entries.remove(wireKey);
            return null;
        }
        return entry;
    }

    private static String compose(CacheNamespace namespace, CacheKey key) {
        return namespace.prefix() + ":" + key.value();
    }

    /** Visible for tests that need to assert nothing was retained. */
    public int size() {
        return entries.size();
    }

    private record Entry(String json, Instant expiresAt) {
    }

    @FunctionalInterface
    private interface JsonReader<T> {
        T read(String raw) throws Exception;
    }
}
