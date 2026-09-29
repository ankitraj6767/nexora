package com.nexora.profiles.domain;

import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.cache.TransactionalEviction;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * The profile hot cache: {@link ProfileProjection} by account id ({@code CacheNamespace.PROFILE}) and handle →
 * account id ({@code CacheNamespace.HANDLE_TO_ID}).
 *
 * <h2>What it may and may not answer</h2>
 * Only "what does this account's profile row say". Never "may this viewer see it": {@code ProfileService} runs the
 * privacy gate, the relationship load and every field gate on each read, after this cache. Removing this class
 * from the call path changes latency and nothing else (ADR 0003).
 *
 * <h2>Keys</h2>
 * {@code prof:<accountId>} and {@code handle:<handle as identity stores it>} — trimmed and lower-cased, the same
 * normalisation {@code identity.domain.HandleNormaliser#normalise} applies, because identity evicts the handle key
 * on a handle change and the two must name the same entry. A handle outside the handle character set is never a
 * key: it cannot name an account, and a user-supplied path segment must not reach {@link CacheKey}'s part rules.
 *
 * <h2>Invalidation</h2>
 * {@link #evict} is loud and runs twice ({@link TransactionalEviction}): inside the writing transaction, so an
 * unreachable Redis fails the write instead of reporting success over a stale entry, and again after it completes,
 * so a read that raced the commit cannot re-cache the old row for the TTL. Identity evicts the same keys for the
 * fields it owns (handle, display name, state) — see {@code AccountDirectoryService}.
 *
 * <p>Built without a {@link CachePort} ({@link #uncached()}) every method goes straight to its loader; that is the
 * shape unit tests of {@code ProfileService} that predate this class get.
 */
@Component
public class ProfileCache {

    /** The handle character set, generously bounded. Anything else is looked up uncached. */
    private static final Pattern CACHEABLE_HANDLE = Pattern.compile("^[a-z0-9_.]{1,32}$");

    private final CachePort cache;

    @Autowired
    public ProfileCache(CachePort cache) {
        this.cache = cache;
    }

    /** A pass-through: every read loads, every eviction is a no-op. */
    public static ProfileCache uncached() {
        return new ProfileCache(null);
    }

    /** The handle as identity stores it, or null when it could not be one. */
    static String normaliseHandle(String raw) {
        if (raw == null) {
            return null;
        }
        String handle = raw.trim().toLowerCase(Locale.ROOT);
        return CACHEABLE_HANDLE.matcher(handle).matches() ? handle : null;
    }

    /**
     * Handle → account id. Absence is not cached ({@code HANDLE_TO_ID}), so a freshly registered handle resolves on
     * its first read.
     */
    Optional<UUID> idForHandle(String rawHandle, Supplier<Optional<UUID>> loader) {
        String handle = normaliseHandle(rawHandle);
        if (cache == null || handle == null) {
            return loader.get();
        }
        return cache.getOrLoad(CacheNamespace.HANDLE_TO_ID, CacheKey.of(handle), UUID.class, loader);
    }

    /** One projection, read through. */
    Optional<ProfileProjection> byId(UUID userId, Supplier<Optional<ProfileProjection>> loader) {
        if (cache == null) {
            return loader.get();
        }
        return cache.getOrLoad(CacheNamespace.PROFILE, CacheKey.of(userId), ProfileProjection.class, loader);
    }

    /**
     * Many projections: one batch cache read, then one batch load for the misses, which are cached.
     *
     * @param loader given the ids that missed, returns the projections that exist; ids with no account are absent
     * @return found projections keyed by id; ids with no account are absent
     */
    Map<UUID, ProfileProjection> byIds(Collection<UUID> userIds,
                                       Function<Set<UUID>, Collection<ProfileProjection>> loader) {
        Set<UUID> wanted = new LinkedHashSet<>(userIds);
        Map<UUID, ProfileProjection> found = new LinkedHashMap<>();
        if (wanted.isEmpty()) {
            return found;
        }
        if (cache != null) {
            List<CacheKey> keys = new ArrayList<>(wanted.size());
            wanted.forEach(id -> keys.add(CacheKey.of(id)));
            Map<CacheKey, ProfileProjection> hits = cache.getAll(CacheNamespace.PROFILE, keys, ProfileProjection.class);
            for (UUID id : wanted) {
                ProfileProjection hit = hits.get(CacheKey.of(id));
                // A value under the wrong key would be a bug elsewhere; it is treated as a miss, not served.
                if (hit != null && id.equals(hit.userId())) {
                    found.put(id, hit);
                }
            }
        }
        Set<UUID> missing = new LinkedHashSet<>(wanted);
        missing.removeAll(found.keySet());
        if (missing.isEmpty()) {
            return found;
        }
        for (ProfileProjection loaded : loader.apply(missing)) {
            found.put(loaded.userId(), loaded);
            remember(loaded);
        }
        return found;
    }

    /**
     * Caches a projection loaded outside {@link #byId} — the authoritative fallback in {@code ProfileService} — and
     * its handle mapping. Best-effort, like every cache write.
     */
    void remember(ProfileProjection projection) {
        if (cache == null) {
            return;
        }
        cache.put(CacheNamespace.PROFILE, CacheKey.of(projection.userId()), projection);
    }

    /** Remembers {@code handle → userId} after an authoritative lookup. */
    void rememberHandle(String rawHandle, UUID userId) {
        String handle = normaliseHandle(rawHandle);
        if (cache == null || handle == null) {
            return;
        }
        cache.put(CacheNamespace.HANDLE_TO_ID, CacheKey.of(handle), userId);
    }

    /**
     * Drops an account's projection, now and after the transaction completes.
     *
     * <p>Public for {@code ProfileAccountErasure}, which deletes the row the projection was built from.
     *
     * @throws CachePort.CacheEvictionFailedException when the immediate eviction fails; the caller lets it fail the
     *         write
     */
    public void evict(UUID userId) {
        TransactionalEviction.evict(cache, CacheNamespace.PROFILE, CacheKey.of(userId));
    }
}
