package com.nexora.platform.cache;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.LongSupplier;

/**
 * The {@link CacheNamespace#UNREAD_COUNT} contract in one place: key {@code unread:<kind>:<accountId>}, read through,
 * evicted by the writes that move the count.
 *
 * <p>Static helpers over a {@link CachePort} rather than a bean, so the owning module's service holds the port it
 * already needs and the key shape cannot drift between the reader and the evictors. A null port means "uncached":
 * the loader runs and evictions are no-ops, which is what unit tests built with a legacy constructor get.
 *
 * <h2>Staleness</h2>
 * The 30-second TTL is the ceiling on a lost eviction. That is acceptable for a badge number, which is why the
 * create and read paths use {@link #evictQuietly} — a notification must not fail to exist because Redis blinked.
 * The block purge uses {@link #evict}: the count there includes rows from somebody the viewer can no longer see,
 * and the purge handler retries on failure rather than leaving that number up.
 */
public final class UnreadCounts {

    /** {@code notifications_notification} rows with {@code read_at IS NULL}. */
    public static final String NOTIFICATIONS = "notifications";

    /** Conversations with an unread message from somebody else ({@code ParticipantRepository}). */
    public static final String CONVERSATIONS = "conversations";

    private UnreadCounts() {
    }

    public static CacheKey key(String kind, UUID accountId) {
        return CacheKey.of(kind, accountId.toString());
    }

    /** The count, from the cache or {@code loader}; the loaded value is cached for the namespace TTL. */
    public static long count(CachePort cache, String kind, UUID accountId, LongSupplier loader) {
        if (cache == null) {
            return loader.getAsLong();
        }
        return cache.getOrLoad(CacheNamespace.UNREAD_COUNT, key(kind, accountId), Long.class,
                        () -> Optional.of(loader.getAsLong()))
                .orElse(0L);
    }

    /** Loud: throws when the immediate eviction fails. See {@link TransactionalEviction#evict}. */
    public static void evict(CachePort cache, String kind, Collection<UUID> accountIds) {
        TransactionalEviction.evict(cache, CacheNamespace.UNREAD_COUNT, keys(kind, accountIds));
    }

    /** Quiet: a failure is logged and the TTL bounds it. See {@link TransactionalEviction#evictQuietly}. */
    public static void evictQuietly(CachePort cache, String kind, Collection<UUID> accountIds) {
        TransactionalEviction.evictQuietly(cache, CacheNamespace.UNREAD_COUNT, keys(kind, accountIds));
    }

    private static List<CacheKey> keys(String kind, Collection<UUID> accountIds) {
        List<CacheKey> keys = new ArrayList<>();
        for (UUID id : new LinkedHashSet<>(accountIds)) {
            if (id != null) {
                keys.add(key(kind, id));
            }
        }
        return keys;
    }
}
