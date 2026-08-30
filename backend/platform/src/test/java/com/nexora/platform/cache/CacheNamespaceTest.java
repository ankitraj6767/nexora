package com.nexora.platform.cache;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.time.Duration;
import java.util.HashSet;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link CacheNamespace} — the catalogue that makes brief §33's documentation requirement checkable.
 *
 * <p>These are invariants of the <em>catalogue</em>, not of any one entry, which is why they are worth
 * having: they hold for every namespace added later without anybody remembering to add a test.
 */
class CacheNamespaceTest {

    @Nested
    @DisplayName("catalogue invariants")
    class Catalogue {

        @ParameterizedTest
        @EnumSource(CacheNamespace.class)
        void everyNamespaceHasAPositiveTtl(CacheNamespace namespace) {
            // The constructor already refuses a non-positive TTL, so this asserts the enum initialised
            // at all — which is the point: a zero TTL would be a compile-time-valid, boot-time failure.
            assertThat(namespace.ttl()).isGreaterThan(Duration.ZERO);
        }

        @ParameterizedTest
        @EnumSource(CacheNamespace.class)
        void noTtlExceedsAnHour(CacheNamespace namespace) {
            // A cache is not a store. An hour is already long enough that a lost eviction is a real
            // staleness window; anything beyond it is a second source of truth with extra steps.
            assertThat(namespace.ttl()).isLessThanOrEqualTo(Duration.ofHours(1));
        }

        @Test
        void wirePrefixesAreUniqueAndShort() {
            // A shared prefix would let two namespaces address each other's entries, defeating the
            // separation CacheKeyTest asserts from the other side.
            Set<String> seen = new HashSet<>();
            for (CacheNamespace namespace : CacheNamespace.values()) {
                assertThat(seen.add(namespace.prefix()))
                        .as("prefix %s of %s is not unique", namespace.prefix(), namespace)
                        .isTrue();
                assertThat(namespace.prefix()).matches("[a-z]{3,8}");
            }
        }

        @Test
        @DisplayName("the namespace a privacy decision is read from is never staler than what it gates")
        void relationshipIsNoStalerThanTheContentItGates() {
            // RELATIONSHIP feeds VisibilityEvaluator, so its TTL is the ceiling on how long a block can
            // fail to be in force if an eviction is lost. Asserted so that raising it for a throughput
            // win has to break a test that says why not to.
            //
            // Deliberately *not* "RELATIONSHIP has the global minimum TTL". UNREAD_COUNT is shorter and
            // that is fine — a counter is not a visibility decision, and coupling the two would mean any
            // future short-lived namespace forces this one shorter for no reason. The invariant is
            // relative to the namespaces whose disclosure RELATIONSHIP actually decides.
            assertThat(CacheNamespace.RELATIONSHIP.ttl())
                    .as("a stale relationship would keep serving content a block should have hidden")
                    .isLessThanOrEqualTo(CacheNamespace.PROFILE.ttl())
                    .isLessThanOrEqualTo(CacheNamespace.FEED_PAGE.ttl());

            // And an absolute ceiling, so it cannot drift upward while still satisfying the comparison
            // above by dragging PROFILE and FEED_PAGE up with it.
            assertThat(CacheNamespace.RELATIONSHIP.ttl()).isLessThanOrEqualTo(Duration.ofMinutes(1));
        }

        @Test
        @DisplayName("nothing that resolves an identity caches absence")
        void identityResolutionNeverCachesAbsence() {
            // A negative entry on either of these is the bug where a newly created account cannot be
            // found by the handle it just registered.
            assertThat(CacheNamespace.HANDLE_TO_ID.cachesAbsence()).isFalse();
            assertThat(CacheNamespace.PROFILE.cachesAbsence()).isFalse();
            assertThat(CacheNamespace.RELATIONSHIP.cachesAbsence()).isFalse();
        }
    }

    @Nested
    @DisplayName("TTL jitter")
    class Jitter {

        @ParameterizedTest
        @EnumSource(CacheNamespace.class)
        void jitterStaysWithinAnEighthOfTheNominalTtl(CacheNamespace namespace) {
            long nominal = namespace.ttl().toSeconds();
            long span = Math.max(1, nominal / 8);
            for (long hash = -1000; hash <= 1000; hash++) {
                long jittered = namespace.ttlWithJitter(hash).toSeconds();
                assertThat(jittered)
                        .as("hash %d on %s", hash, namespace)
                        .isBetween(Math.max(1, nominal - span), nominal + span);
            }
        }

        @ParameterizedTest
        @EnumSource(CacheNamespace.class)
        void jitterIsDeterministic(CacheNamespace namespace) {
            // Re-writing the same key must not walk its expiry, or the documented TTL is a fiction for
            // any key that is written more than once.
            assertThat(namespace.ttlWithJitter(12345L)).isEqualTo(namespace.ttlWithJitter(12345L));
        }

        @Test
        @DisplayName("Long.MIN_VALUE does not produce a negative TTL")
        void extremeHashesAreHandled() {
            // Math.abs(Long.MIN_VALUE) is negative, which is why the implementation uses floorMod. A
            // negative Duration passed to Redis SET EX is an error at the call site, far from here.
            for (CacheNamespace namespace : CacheNamespace.values()) {
                assertThat(namespace.ttlWithJitter(Long.MIN_VALUE)).isGreaterThan(Duration.ZERO);
                assertThat(namespace.ttlWithJitter(Long.MAX_VALUE)).isGreaterThan(Duration.ZERO);
            }
        }

        @Test
        void jitterActuallySpreadsRatherThanReturningTheNominalTtl() {
            // A jitter function that always returned the nominal TTL would pass every bound check above
            // while providing none of the protection it exists for.
            Set<Duration> distinct = new HashSet<>();
            for (long hash = 0; hash < 200; hash++) {
                distinct.add(CacheNamespace.PROFILE.ttlWithJitter(hash));
            }
            assertThat(distinct).hasSizeGreaterThan(1);
        }
    }
}
