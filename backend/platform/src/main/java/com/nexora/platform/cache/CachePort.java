package com.nexora.platform.cache;

import com.fasterxml.jackson.core.type.TypeReference;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * The only way anything in Nexora caches a value.
 *
 * <h2>The database is authoritative</h2>
 * Brief §33. Every method here is safe to remove from a call path without changing the answer the caller
 * produces — only how long it took. Nothing may be written here and nowhere else, and no read may
 * <em>only</em> consult the cache. {@link #getOrLoad} exists to make the correct shape the shortest one
 * to type.
 *
 * <h2>Reads fail open, evictions fail loud</h2>
 * This asymmetry is the most important thing in the package.
 *
 * <p>A read that cannot reach Redis costs a database query. That is a latency problem, so
 * {@link #get} returns empty and {@link #getOrLoad} calls the loader, and the request succeeds. Brief
 * §50 requires exactly this: posting must keep working when Redis is down.
 *
 * <p>An <b>eviction</b> that cannot reach Redis is a different class of event. The stale value keeps
 * being served for the remainder of its TTL, and the reason something is being evicted is usually that
 * it just became wrong — a block was created, an audience was narrowed, a profile was made private. A
 * silently dropped eviction is therefore a disclosure with a timer on it, not a slowdown. So
 * {@link #evict} throws, and callers are expected to let that fail the transaction that was trying to
 * make the change, because a privacy change that reports success while the old value is still being
 * served is worse than one that reports failure.
 *
 * <p>This is why {@link CacheNamespace#RELATIONSHIP} has a sixty-second TTL. It bounds the damage from
 * the one case this design cannot cover: the process crashing between the commit and the eviction.
 *
 * <h2>Stampede</h2>
 * Not prevented, and that is deliberate. Single-flighting through a distributed lock trades a bounded
 * number of duplicate loads for an unbounded wait on a lock holder that may have died, and adds a
 * failure mode to the path that is supposed to be the resilient one. {@link CacheNamespace}'s jitter
 * removes the synchronised-expiry case, which is the one that actually produces a herd; concurrent
 * misses on a single hot key produce a handful of duplicate loads, which the database can absorb.
 */
public interface CachePort {

    /**
     * Reads a cached value.
     *
     * <p>Returns empty on a miss, on a deserialisation failure, and on any cache outage — the caller
     * cannot distinguish them and must not need to.
     */
    <T> Optional<T> get(CacheNamespace namespace, CacheKey key, Class<T> type);

    /** As {@link #get(CacheNamespace, CacheKey, Class)}, for generic types such as {@code List<T>}. */
    <T> Optional<T> get(CacheNamespace namespace, CacheKey key, TypeReference<T> type);

    /**
     * Reads several keys of one namespace, for batch hydration.
     *
     * <p>Returns only the keys that hit; a caller loads the rest from the source of truth in one batch and
     * {@link #put}s them. Fails open like {@link #get}: an outage returns an empty map, so every key is a
     * miss and the caller's batch load answers the whole request. Implementations that can do it in one
     * round trip should — {@link RedisCache} uses one {@code MGET} — because a page of fifty ids read with
     * fifty {@code GET}s is slower than the database query it is meant to save.
     *
     * <p>Absence sentinels are reported as misses here. The only namespaces read in batch do not cache
     * absence, and a caller that needed the distinction would use {@link #getOrLoad} per key.
     */
    default <T> Map<CacheKey, T> getAll(CacheNamespace namespace, Collection<CacheKey> keys, Class<T> type) {
        Map<CacheKey, T> found = new LinkedHashMap<>();
        for (CacheKey key : keys) {
            get(namespace, key, type).ifPresent(value -> found.put(key, value));
        }
        return found;
    }

    /**
     * Returns the cached value, or loads it, caches it and returns it.
     *
     * <p>The loader is called at most once per invocation and is never called inside a Redis call, so a
     * slow loader cannot hold a connection. A loader returning empty is cached only when
     * {@link CacheNamespace#cachesAbsence()} is true.
     *
     * <p>A loader throwing propagates unchanged. Swallowing it would turn a database failure into a
     * cache miss and then into a wrong answer.
     */
    <T> Optional<T> getOrLoad(CacheNamespace namespace,
                              CacheKey key,
                              Class<T> type,
                              Supplier<Optional<T>> loader);

    /** As {@link #getOrLoad}, for generic types. */
    <T> Optional<T> getOrLoad(CacheNamespace namespace,
                              CacheKey key,
                              TypeReference<T> type,
                              Supplier<Optional<T>> loader);

    /**
     * Writes a value with the namespace's jittered TTL.
     *
     * <p>Best-effort: a failure here is logged and swallowed, because a value that did not get cached is
     * only slower to read next time.
     */
    <T> void put(CacheNamespace namespace, CacheKey key, T value);

    /**
     * Removes a key.
     *
     * @throws CacheEvictionFailedException if the removal could not be confirmed. Callers changing
     *         anything privacy-bearing must let this propagate; see the class javadoc.
     */
    void evict(CacheNamespace namespace, CacheKey key);

    /**
     * Removes several keys, atomically where the backend allows it.
     *
     * <p>Exists because the common case is a change that invalidates a pair — a block evicting both
     * orderings of {@link CacheNamespace#RELATIONSHIP} — and doing that as two calls means the second
     * can fail after the first succeeded.
     *
     * @throws CacheEvictionFailedException if any removal could not be confirmed.
     */
    void evictAll(CacheNamespace namespace, Iterable<CacheKey> keys);

    /**
     * Removes every key in a namespace.
     *
     * <p>For deployment-time invalidation when a projection's shape changes, and for tests. Not for
     * request paths: it is O(namespace) on the server. Implementations must use a cursored scan and
     * never {@code KEYS}, which blocks Redis for the duration.
     *
     * @throws CacheEvictionFailedException if the scan could not complete.
     */
    void evictNamespace(CacheNamespace namespace);

    /** Thrown when an eviction could not be confirmed. See the class javadoc for why this is loud. */
    class CacheEvictionFailedException extends RuntimeException {
        private static final long serialVersionUID = 1L;

        public CacheEvictionFailedException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
