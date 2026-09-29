package com.nexora.platform.cache;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Collection;
import java.util.List;

/**
 * Evicts cache keys from inside a write transaction: once now, and once more when the transaction completes.
 *
 * <h2>Why twice</h2>
 * An eviction inside the transaction is the one that can fail the write — {@link CachePort#evict} throws, and the
 * caller lets that roll the change back rather than report success with the old value still being served. But on
 * its own it leaves a window: between the eviction and the commit, any read (another request, or a read later in
 * this same transaction) misses, loads the <em>pre-commit</em> row — or this transaction's uncommitted one — and
 * caches it for the whole TTL. The second eviction, from {@code afterCompletion}, closes that window on commit and
 * on rollback alike. It cannot fail the write any more (the transaction is over), so a failure there is logged.
 *
 * <p>With no transaction active only the immediate eviction runs; there is no later point to repeat it at.
 *
 * <h2>Loud or quiet</h2>
 * {@link #evict} is for values a privacy or correctness decision is made from: a failed immediate eviction throws
 * {@link CachePort.CacheEvictionFailedException}. {@link #evictQuietly} is for values whose staleness is bounded by
 * a short TTL and costs only a briefly wrong number (an unread badge), where failing the write would be worse than
 * the stale value — a notification that is never created because Redis blinked is a lost notification. Both are
 * explicit at the call site, so nobody gets the quiet form by default.
 *
 * <p>A cursor-scanning namespace eviction is deliberately not offered: it is O(namespace) and has no place inside a
 * request's transaction.
 */
public final class TransactionalEviction {

    private static final Logger log = LoggerFactory.getLogger(TransactionalEviction.class);

    private TransactionalEviction() {
    }

    /**
     * Evicts now, throwing if that fails, and again after the surrounding transaction completes.
     *
     * @throws CachePort.CacheEvictionFailedException if the immediate eviction could not be confirmed
     */
    public static void evict(CachePort cache, CacheNamespace namespace, Collection<CacheKey> keys) {
        List<CacheKey> batch = List.copyOf(keys);
        if (cache == null || batch.isEmpty()) {
            return;
        }
        cache.evictAll(namespace, batch);
        repeatOnCompletion(cache, namespace, batch);
    }

    /** {@link #evict} for a single key. */
    public static void evict(CachePort cache, CacheNamespace namespace, CacheKey key) {
        evict(cache, namespace, List.of(key));
    }

    /**
     * As {@link #evict}, except that a failed immediate eviction is logged instead of thrown. Only for values whose
     * staleness the namespace TTL bounds acceptably — see the class comment.
     */
    public static void evictQuietly(CachePort cache, CacheNamespace namespace, Collection<CacheKey> keys) {
        List<CacheKey> batch = List.copyOf(keys);
        if (cache == null || batch.isEmpty()) {
            return;
        }
        try {
            cache.evictAll(namespace, batch);
        } catch (RuntimeException e) {
            log.warn("Could not evict {} key(s) from {}; the old value stands for at most the TTL ({}): {}",
                    batch.size(), namespace, namespace.ttl(), e.getMessage());
        }
        repeatOnCompletion(cache, namespace, batch);
    }

    private static void repeatOnCompletion(CachePort cache, CacheNamespace namespace, List<CacheKey> batch) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCompletion(int status) {
                try {
                    cache.evictAll(namespace, batch);
                } catch (RuntimeException e) {
                    // The write has already committed or rolled back; nothing left to fail. The TTL bounds it.
                    log.warn("Post-transaction eviction of {} key(s) from {} failed; bounded by the TTL ({}): {}",
                            batch.size(), namespace, namespace.ttl(), e.getMessage());
                }
            }
        });
    }
}
