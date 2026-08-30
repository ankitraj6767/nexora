package com.nexora.platform.cache;

import java.util.Arrays;
import java.util.UUID;

/**
 * A typed, namespaced cache key built from parts rather than concatenated by the caller.
 *
 * <h2>Why not a String</h2>
 * Two bugs that string keys make easy and this makes impossible.
 *
 * <p>The first is <b>collision across shapes</b>. {@code "a:b" + ":" + "c"} and
 * {@code "a" + ":" + "b:c"} are the same string. With a viewer id and a target id that is harmless
 * because both are fixed-width UUIDs, but with a handle and a locale — both variable-length and
 * user-influenced — it means one person's cache entry can be addressed by another person's key. Parts
 * are validated to contain no separator, so the encoding is injective.
 *
 * <p>The second is <b>cross-namespace reads</b>. The namespace is not part of this object; it is
 * supplied to {@link CachePort} alongside it, and the port composes the two. A caller therefore cannot
 * read a key out of a namespace it was not written into, which is what stops a profile projection being
 * deserialised as a relationship snapshot after somebody copies a line.
 */
public final class CacheKey {

    private static final char SEPARATOR = ':';
    private static final int MAX_PART_LENGTH = 128;

    private final String value;

    private CacheKey(String value) {
        this.value = value;
    }

    /** Builds a key from parts. Parts may not be blank, contain {@code :}, or exceed 128 characters. */
    public static CacheKey of(String... parts) {
        if (parts == null || parts.length == 0) {
            throw new IllegalArgumentException("A cache key needs at least one part");
        }
        StringBuilder joined = new StringBuilder();
        for (int i = 0; i < parts.length; i++) {
            String part = parts[i];
            if (part == null || part.isBlank()) {
                throw new IllegalArgumentException("Cache key part " + i + " is blank");
            }
            if (part.indexOf(SEPARATOR) >= 0) {
                // Rejected rather than escaped. Escaping is a second encoding to get right, and no
                // legitimate part here needs a colon.
                throw new IllegalArgumentException("Cache key part " + i + " contains the separator");
            }
            if (part.length() > MAX_PART_LENGTH) {
                throw new IllegalArgumentException(
                        "Cache key part " + i + " exceeds " + MAX_PART_LENGTH + " characters");
            }
            if (i > 0) {
                joined.append(SEPARATOR);
            }
            joined.append(part);
        }
        return new CacheKey(joined.toString());
    }

    /** Convenience for the overwhelmingly common single-id key. */
    public static CacheKey of(UUID id) {
        return of(id.toString());
    }

    /** Convenience for the viewer↔target pair keys. Order is significant and preserved. */
    public static CacheKey of(UUID first, UUID second) {
        return of(first.toString(), second.toString());
    }

    public String value() {
        return value;
    }

    /**
     * A stable hash for TTL jitter.
     *
     * <p>{@code String.hashCode} rather than anything cryptographic: this feeds
     * {@link CacheNamespace#ttlWithJitter(long)} and nothing else, so it needs to be stable across
     * processes within one release, not unpredictable. It is deliberately never used to derive a key.
     */
    public long jitterHash() {
        return value.hashCode();
    }

    @Override
    public boolean equals(Object other) {
        return other instanceof CacheKey key && value.equals(key.value);
    }

    @Override
    public int hashCode() {
        return value.hashCode();
    }

    /**
     * Deliberately returns the key and not the value it addresses.
     *
     * <p>Keys carry account ids, which are not secret but are personal, so this is safe in a log line
     * while a cached value would not be.
     */
    @Override
    public String toString() {
        return value;
    }

    /** Used by {@link CachePort} implementations to build a wire key. Not part of the caller's API. */
    static String compose(String instancePrefix, CacheNamespace namespace, CacheKey key) {
        return instancePrefix + namespace.prefix() + SEPARATOR + key.value;
    }

    /** Used by {@link CachePort} implementations for namespace-wide scans. */
    static String namespaceScanPattern(String instancePrefix, CacheNamespace namespace) {
        return instancePrefix + namespace.prefix() + SEPARATOR + "*";
    }

    static String describeParts(String... parts) {
        return Arrays.toString(parts);
    }
}
