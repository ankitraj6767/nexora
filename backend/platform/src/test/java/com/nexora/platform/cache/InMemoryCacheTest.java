package com.nexora.platform.cache;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link CachePort}'s behavioural contract, exercised through {@link InMemoryCache}.
 *
 * <h2>Why these are here and not against a real Redis</h2>
 * Each property below is about <em>when the loader runs</em> and <em>when an entry stops existing</em>.
 * Both are invisible from outside a cache that works: a correct cache and a cache that ignores its TTL
 * return the same value to the same caller. So they are asserted by counting loader invocations and by
 * moving an injected clock, neither of which a test against a live Redis can do without sleeping —
 * which {@code docs/testing/TEST_STRATEGY.md} §14 forbids.
 */
class InMemoryCacheTest {

    private static final UUID ID = UUID.fromString("018f5b7c-0000-7000-8000-00000000000a");

    private MutableClock clock;
    private InMemoryCache cache;
    private AtomicInteger loads;

    @BeforeEach
    void setUp() {
        clock = new MutableClock(Instant.parse("2026-08-30T10:00:00Z"));
        cache = new InMemoryCache(new ObjectMapper(), clock);
        loads = new AtomicInteger();
    }

    private Optional<String> load(String value) {
        loads.incrementAndGet();
        return Optional.ofNullable(value);
    }

    @Nested
    @DisplayName("read-through")
    class ReadThrough {

        @Test
        void aMissCallsTheLoaderExactlyOnceAndCachesTheResult() {
            CacheKey key = CacheKey.of(ID);

            assertThat(cache.getOrLoad(CacheNamespace.PROFILE, key, String.class, () -> load("Ankit")))
                    .contains("Ankit");
            assertThat(loads).hasValue(1);

            assertThat(cache.getOrLoad(CacheNamespace.PROFILE, key, String.class, () -> load("Ankit")))
                    .contains("Ankit");
            assertThat(loads)
                    .as("the second read must be served from the cache")
                    .hasValue(1);
        }

        @Test
        void aLoaderThrowingPropagatesRatherThanBecomingAMiss() {
            // Swallowing this would turn a database outage into an empty Optional, and an empty Optional
            // into a 404 on content that exists.
            assertThat(org.assertj.core.api.Assertions.catchThrowable(() ->
                    cache.getOrLoad(CacheNamespace.PROFILE, CacheKey.of(ID), String.class,
                            () -> {
                                throw new IllegalStateException("database down");
                            })))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessage("database down");
        }

        @Test
        void aGenericTypeSurvivesTheRoundTrip() {
            CacheKey key = CacheKey.of("feed", ID.toString());
            TypeReference<List<String>> type = new TypeReference<>() {
            };

            assertThat(cache.getOrLoad(CacheNamespace.FEED_PAGE, key, type,
                    () -> Optional.of(List.of("a", "b"))))
                    .contains(List.of("a", "b"));
            assertThat(cache.get(CacheNamespace.FEED_PAGE, key, type))
                    .contains(List.of("a", "b"));
        }

        @Test
        @DisplayName("the cache hands back a copy, not the instance it was given")
        void valuesAreNotSharedByReference() {
            // Matches Redis, where a value is always bytes. A cache returning the same mutable list to
            // two callers works locally and diverges in production, which is the worst failure shape.
            CacheKey key = CacheKey.of("feed", ID.toString());
            TypeReference<List<String>> type = new TypeReference<>() {
            };
            List<String> stored = new java.util.ArrayList<>(List.of("a"));
            cache.put(CacheNamespace.FEED_PAGE, key, stored);

            stored.add("mutated-after-put");

            assertThat(cache.get(CacheNamespace.FEED_PAGE, key, type)).contains(List.of("a"));
        }
    }

    @Nested
    @DisplayName("absence")
    class Absence {

        @Test
        void isRememberedOnlyForNamespacesThatOptIn() {
            // UNREAD_COUNT opts in: a zero is the common answer and is cheap to be briefly wrong about.
            assertThat(CacheNamespace.UNREAD_COUNT.cachesAbsence()).isTrue();
            CacheKey key = CacheKey.of("notifications", ID.toString());

            assertThat(cache.getOrLoad(CacheNamespace.UNREAD_COUNT, key, String.class, () -> load(null)))
                    .isEmpty();
            assertThat(cache.getOrLoad(CacheNamespace.UNREAD_COUNT, key, String.class, () -> load(null)))
                    .isEmpty();
            assertThat(loads)
                    .as("the remembered absence must not re-run the loader")
                    .hasValue(1);
        }

        @Test
        @DisplayName("a handle that does not resolve is retried, because it may exist a second later")
        void isNotRememberedForIdentityNamespaces() {
            CacheKey key = CacheKey.of("newhandle");

            assertThat(cache.getOrLoad(CacheNamespace.HANDLE_TO_ID, key, String.class, () -> load(null)))
                    .isEmpty();
            assertThat(cache.getOrLoad(CacheNamespace.HANDLE_TO_ID, key, String.class, () -> load(null)))
                    .isEmpty();
            assertThat(loads)
                    .as("a negative entry here is the just-registered-handle bug")
                    .hasValue(2);
        }

        @Test
        void aRememberedAbsenceIsReplacedOnceTheValueExists() {
            CacheKey key = CacheKey.of("notifications", ID.toString());
            cache.getOrLoad(CacheNamespace.UNREAD_COUNT, key, String.class, () -> load(null));

            // The eviction is what the producing write is responsible for. Without it the absence stands
            // until its TTL, which is the whole reason cachesAbsence is opt-in.
            cache.evict(CacheNamespace.UNREAD_COUNT, key);

            assertThat(cache.getOrLoad(CacheNamespace.UNREAD_COUNT, key, String.class, () -> load("7")))
                    .contains("7");
        }
    }

    @Nested
    @DisplayName("expiry")
    class Expiry {

        @Test
        void anEntryStopsBeingServedOnceItsTtlHasPassed() {
            CacheKey key = CacheKey.of(ID);
            cache.getOrLoad(CacheNamespace.PROFILE, key, String.class, () -> load("Ankit"));

            // Past the nominal TTL plus the widest possible jitter, so the assertion does not depend on
            // which side of nominal this particular key landed on.
            clock.advance(CacheNamespace.PROFILE.ttl().plus(Duration.ofMinutes(1)));

            assertThat(cache.get(CacheNamespace.PROFILE, key, String.class)).isEmpty();
            cache.getOrLoad(CacheNamespace.PROFILE, key, String.class, () -> load("Ankit"));
            assertThat(loads).hasValue(2);
        }

        @Test
        void anEntryIsStillServedJustBeforeItsTtl() {
            CacheKey key = CacheKey.of(ID);
            cache.getOrLoad(CacheNamespace.PROFILE, key, String.class, () -> load("Ankit"));

            // Below nominal minus the widest jitter, so this cannot flake on an unlucky key hash.
            long span = Math.max(1, CacheNamespace.PROFILE.ttl().toSeconds() / 8);
            clock.advance(CacheNamespace.PROFILE.ttl().minusSeconds(span + 1));

            assertThat(cache.get(CacheNamespace.PROFILE, key, String.class)).contains("Ankit");
        }

        @Test
        void anExpiredEntryIsDroppedRatherThanRetained() {
            cache.put(CacheNamespace.PROFILE, CacheKey.of(ID), "Ankit");
            clock.advance(Duration.ofHours(2));

            cache.get(CacheNamespace.PROFILE, CacheKey.of(ID), String.class);

            assertThat(cache.size())
                    .as("an expired read must not leave the entry behind to accumulate")
                    .isZero();
        }
    }

    @Nested
    @DisplayName("eviction")
    class Eviction {

        @Test
        void evictRemovesOneKeyAndLeavesItsNeighbours() {
            cache.put(CacheNamespace.PROFILE, CacheKey.of(ID), "Ankit");
            CacheKey other = CacheKey.of(UUID.fromString("018f5b7c-0000-7000-8000-00000000000b"));
            cache.put(CacheNamespace.PROFILE, other, "Priya");

            cache.evict(CacheNamespace.PROFILE, CacheKey.of(ID));

            assertThat(cache.get(CacheNamespace.PROFILE, CacheKey.of(ID), String.class)).isEmpty();
            assertThat(cache.get(CacheNamespace.PROFILE, other, String.class)).contains("Priya");
        }

        @Test
        @DisplayName("evictAll covers the both-orderings case a block needs")
        void evictAllRemovesEveryKeyGiven() {
            UUID a = ID;
            UUID b = UUID.fromString("018f5b7c-0000-7000-8000-00000000000b");
            cache.put(CacheNamespace.RELATIONSHIP, CacheKey.of(a, b), "FRIENDS");
            cache.put(CacheNamespace.RELATIONSHIP, CacheKey.of(b, a), "FRIENDS");

            cache.evictAll(CacheNamespace.RELATIONSHIP, List.of(CacheKey.of(a, b), CacheKey.of(b, a)));

            assertThat(cache.get(CacheNamespace.RELATIONSHIP, CacheKey.of(a, b), String.class)).isEmpty();
            assertThat(cache.get(CacheNamespace.RELATIONSHIP, CacheKey.of(b, a), String.class)).isEmpty();
        }

        @Test
        void evictNamespaceLeavesOtherNamespacesIntact() {
            cache.put(CacheNamespace.PROFILE, CacheKey.of(ID), "Ankit");
            cache.put(CacheNamespace.TRENDING, CacheKey.of("posts", "IN"), "topic");

            cache.evictNamespace(CacheNamespace.PROFILE);

            assertThat(cache.get(CacheNamespace.PROFILE, CacheKey.of(ID), String.class)).isEmpty();
            assertThat(cache.get(CacheNamespace.TRENDING, CacheKey.of("posts", "IN"), String.class))
                    .contains("topic");
        }

        @Test
        void evictingSomethingAbsentIsNotAnError() {
            // "It is not there now" is the postcondition, and it already holds. Treating this as a
            // failure would make every idempotent retry path throw.
            cache.evict(CacheNamespace.PROFILE, CacheKey.of(ID));
            cache.evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(ID)));
            assertThat(cache.size()).isZero();
        }

        @Test
        void evictAllWithNoKeysIsANoOp() {
            cache.put(CacheNamespace.PROFILE, CacheKey.of(ID), "Ankit");
            cache.evictAll(CacheNamespace.PROFILE, List.of());
            assertThat(cache.get(CacheNamespace.PROFILE, CacheKey.of(ID), String.class)).contains("Ankit");
        }
    }

    /** A clock the test moves, so expiry is asserted without sleeping. */
    private static final class MutableClock extends Clock {
        private Instant now;

        private MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration by) {
            now = now.plus(by);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
