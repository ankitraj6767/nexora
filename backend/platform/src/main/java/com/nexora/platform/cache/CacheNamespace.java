package com.nexora.platform.cache;

import java.time.Duration;

/**
 * The complete catalogue of cache namespaces, each carrying its own TTL.
 *
 * <h2>Why the TTL lives here and not at the call site</h2>
 * Brief §33 requires a TTL at every call site. The literal reading — a {@code Duration} parameter on
 * {@code put} — is weaker than it looks: a parameter can be handed {@code Duration.ZERO}, or
 * {@code Duration.ofDays(365)} by somebody debugging, and nothing notices. Putting the TTL on the
 * namespace makes a cache write without one unrepresentable, because {@link CachePort} takes no
 * {@code Duration} anywhere in its API.
 *
 * <p>It also makes brief §33's other requirement checkable. Every namespace must state its key shape,
 * source of truth, invalidation trigger and failure behaviour, and because they are all in one enum a
 * reviewer can read the whole cache design in one file instead of grepping for {@code put(}.
 *
 * <h2>Why absence is not cached by default</h2>
 * Caching "not found" is how a freshly registered handle stays unavailable for another ten minutes, and
 * how a just-published post 404s for the person who wrote it. Only namespaces whose misses are both
 * frequent and cheap to be wrong about opt in via {@link #cachesAbsence()}.
 *
 * <h2>Why every TTL is jittered</h2>
 * Entries written together expire together. A fan-out that warms ten thousand profiles in one pass
 * would, exactly one TTL later, miss on all ten thousand within the same second and put the whole herd
 * on the database. {@link #ttlWithJitter(long)} spreads each entry deterministically across a window
 * either side of the nominal TTL, so the reload is smeared rather than synchronised.
 */
public enum CacheNamespace {

    /**
     * A profile projection by account id.
     *
     * <p>Key {@code prof:<accountId>}. Source of truth {@code profiles_profile} plus the handle, display
     * name, state and age band on {@code identity_user}. The value is viewer-independent — never a
     * privacy decision, a relationship or a gated view; the gates run on every read after the cache.
     * Invalidated by {@code ProfileService} on a profile write and by {@code AccountDirectoryService} on a
     * handle, display-name or account-state change. Short TTL because a display name or avatar change that
     * takes minutes to appear reads as a broken product.
     */
    PROFILE(Duration.ofMinutes(5), false),

    /**
     * Handle → account id resolution.
     *
     * <p>Key {@code handle:<lowercased handle>}. Source of truth the unique index on
     * {@code identity_user.handle}. Invalidated on handle change, which also has to evict the old
     * handle, not just write the new one — see {@code AccountDirectoryService#changeHandle}. Readers also
     * check the resolved profile still carries the handle they asked for, so a lost eviction cannot route
     * a released handle to its previous owner.
     *
     * <p>Absence is deliberately <b>not</b> cached even though misses are common: a negative entry here
     * is precisely the bug where somebody registers a handle and cannot then be found by it.
     */
    HANDLE_TO_ID(Duration.ofMinutes(10), false),

    /**
     * The viewer↔target relationship snapshot that {@code VisibilityEvaluator} consumes.
     *
     * <p>Key {@code rel:<viewerId>:<targetId>}. Source of truth {@code socialgraph_*}. Invalidated on
     * every edge change in either direction, and on block, which must evict <b>both</b> orderings
     * because the pair is not symmetric in the key even though a block is symmetric in effect.
     *
     * <p>TTL is 60 seconds and not longer on purpose. This is the value a privacy decision is made
     * from, so its staleness window is the window in which a block is not yet fully in force. Sixty
     * seconds is the ceiling on how wrong an eviction that got lost can leave us.
     */
    RELATIONSHIP(Duration.ofSeconds(60), false),

    /**
     * Ranked timeline page zero, per viewer.
     *
     * <p>Key {@code feed:<viewerId>:<filterHash>}. Source of truth {@code feed_timeline_entry} plus the
     * ranker. Invalidated by TTL only — never explicitly, because a feed is a projection whose inputs
     * change constantly and an invalidation-on-every-input design would evict more often than it hits.
     * Deeper pages are not cached: they are reached by cursor and re-reading them is rare.
     */
    FEED_PAGE(Duration.ofSeconds(90), false),

    /**
     * Unread counters (notifications, conversations) per account.
     *
     * <p>Key {@code unread:<kind>:<accountId>}, kind {@code notifications} or {@code conversations}.
     * Source of truth the owning table's count. Invalidated on write of the underlying row, on the
     * read-marker moving, and on the block purge. Absence <b>is</b> cached: a zero
     * count is the common case, it is cheap to be briefly wrong about, and not caching it means the
     * most-called endpoint on the product counts rows on every poll.
     */
    UNREAD_COUNT(Duration.ofSeconds(30), true),

    /**
     * Resolved feature-flag evaluation per {@code (flag, account)}.
     *
     * <p>Key {@code flag:<flagKey>:<accountId>}. Source of truth {@code featureflags_flag}. Invalidated
     * by Redis pub/sub on any flag write, so a kill switch takes effect in roughly the time one
     * round trip takes rather than at TTL. The TTL is the backstop for a missed message, not the
     * mechanism.
     */
    FEATURE_FLAG(Duration.ofMinutes(5), true),

    /**
     * Runtime configuration snapshot.
     *
     * <p>Key {@code cfg:<key>}. Source of truth {@code platform_runtime_config}. Invalidated by pub/sub
     * on write. Absence is cached because most lookups are for keys that have no override and should
     * fall through to the compiled default without a query each time.
     */
    RUNTIME_CONFIG(Duration.ofMinutes(5), true),

    /**
     * Trending topics and other periodically computed discovery surfaces.
     *
     * <p>Key {@code trend:<surface>:<region>}; search trending adds the page size, as
     * {@code trend:search:<GLOBAL|country>:<limit>}. Source of truth the worker that computes it.
     * Invalidated by the worker evicting the namespace once its replacement has committed ({@code TrendingWorker}).
     * A long TTL is correct here: the value is expensive, changes slowly,
     * and serving a ten-minute-old trending list is not a defect.
     */
    TRENDING(Duration.ofMinutes(10), false),

    /**
     * Aggregate counters that are expensive to recompute (follower counts, reaction totals).
     *
     * <p>Key {@code count:<kind>:<entityId>}. Source of truth the sharded counter tables. Invalidated
     * on counter write. Brief §16 requires these not to become a hot row, and the cache is the read
     * half of that: the shards absorb writes, this absorbs reads.
     */
    COUNTER(Duration.ofMinutes(2), true),

    /**
     * A machine translation of a post or comment that anybody may read.
     *
     * <p>Key {@code transl:<POST|COMMENT>:<targetId>:<sha-256 of the body>:<target language>:<provider>}. Source of
     * truth the translation provider, called with the body as it is now. Never explicitly invalidated: the body hash is
     * in the key, so an edit misses by construction and the old entry ages out on its TTL. An hour, the catalogue's
     * ceiling: long enough that a feed scrolled twice asks once, short enough that a provider switch or a corrected
     * translation is picked up the same session. Viewer-independent — the
     * read gate runs on every request <em>before</em> the cache is consulted, so a cached translation is never a
     * way around a block, an audience change or a removal. Redis is the only store: a translation is never written
     * to the database.
     */
    TRANSLATION(Duration.ofHours(1), false),

    /**
     * The same as {@link #TRANSLATION}, for text whose audience is {@code PRIVATE} or {@code CUSTOM} (or a comment
     * under such a post). Same key shape; a short TTL so a translation of restricted content lives only as long as
     * it is plausibly being re-read, and nowhere but here.
     */
    TRANSLATION_RESTRICTED(Duration.ofMinutes(10), false);

    private final Duration ttl;
    private final boolean cachesAbsence;

    CacheNamespace(Duration ttl, boolean cachesAbsence) {
        if (ttl.isZero() || ttl.isNegative()) {
            throw new IllegalArgumentException("Cache namespace " + name() + " has a non-positive TTL");
        }
        this.ttl = ttl;
        this.cachesAbsence = cachesAbsence;
    }

    /** The nominal TTL. Callers want {@link #ttlWithJitter(long)}. */
    public Duration ttl() {
        return ttl;
    }

    /** True when a loader returning empty should be remembered for the TTL rather than retried. */
    public boolean cachesAbsence() {
        return cachesAbsence;
    }

    /** Short, stable wire prefix. Deliberately not {@code name()}, so renaming the constant is free. */
    public String prefix() {
        return switch (this) {
            case PROFILE -> "prof";
            case HANDLE_TO_ID -> "handle";
            case RELATIONSHIP -> "rel";
            case FEED_PAGE -> "feed";
            case UNREAD_COUNT -> "unread";
            case FEATURE_FLAG -> "flag";
            case RUNTIME_CONFIG -> "cfg";
            case TRENDING -> "trend";
            case COUNTER -> "count";
            case TRANSLATION -> "transl";
            case TRANSLATION_RESTRICTED -> "translr";
        };
    }

    /**
     * The TTL spread deterministically over ±12.5% using the key's own hash.
     *
     * <p>Deterministic rather than random so that re-writing the same key does not walk its expiry
     * forward or backward on each write, which would make the effective TTL of a frequently rewritten
     * key unpredictable. ±12.5% is enough to break up a synchronised herd and small enough that the
     * documented TTL above is still true to within a rounding error.
     */
    public Duration ttlWithJitter(long keyHash) {
        long seconds = ttl.toSeconds();
        long span = Math.max(1, seconds / 8);
        // floorMod keeps the offset non-negative for negative hashes, which Math.abs does not for
        // Long.MIN_VALUE.
        long offset = Math.floorMod(keyHash, (2 * span) + 1) - span;
        return Duration.ofSeconds(Math.max(1, seconds + offset));
    }
}
