package com.nexora.platform.idempotency;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The {@link IdempotencyStore} state machine, exercised through {@link InMemoryIdempotencyStore}.
 *
 * <h2>What is being pinned</h2>
 * Four outcomes and two TTLs. Every transition below is invisible from outside a store that works — a
 * correct store and one that ignores its reservation TTL return the same thing to the same caller — so
 * they are asserted by moving an injected clock rather than by sleeping.
 *
 * <p>The transition that matters most is {@link Lifecycle#aFailedOperationReleasesTheReservation()}.
 * Without {@code abandon}, one transient failure leaves the key claimed for the full reservation TTL and
 * every retry is refused — turning a single failed request into a minutes-long outage for that client,
 * which is the exact situation idempotency was meant to improve.
 */
class IdempotencyStoreContractTest {

    private static final UUID ACTOR = UUID.fromString("018f5b7c-0000-7000-8000-00000000000a");
    private static final String ROUTE = "POST /api/v1/posts";
    private static final String KEY = "client-key-0001";

    private MutableClock clock;
    private InMemoryIdempotencyStore store;
    private IdempotencyScope scope;
    private String fingerprint;

    @BeforeEach
    void setUp() {
        clock = new MutableClock(Instant.parse("2026-08-30T10:00:00Z"));
        store = new InMemoryIdempotencyStore(clock);
        scope = new IdempotencyScope(ACTOR, ROUTE, KEY);
        fingerprint = IdempotencyScope.fingerprint("POST", "/api/v1/posts", "{\"body\":\"hello\"}");
    }

    @Nested
    @DisplayName("lifecycle")
    class Lifecycle {

        @Test
        void aFirstRequestProceeds() {
            assertThat(store.reserve(scope, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.PROCEED);
        }

        @Test
        void aRetryAfterCompletionReplaysTheStoredResponse() {
            store.reserve(scope, fingerprint);
            store.complete(scope, "{\"id\":\"post-1\"}");

            IdempotencyStore.Reservation replay = store.reserve(scope, fingerprint);

            assertThat(replay.outcome()).isEqualTo(IdempotencyStore.Outcome.REPLAY);
            assertThat(replay.storedResponse()).contains("{\"id\":\"post-1\"}");
        }

        @Test
        @DisplayName("a concurrent retry is told the first is still running")
        void aSecondRequestWhileTheFirstIsRunningIsInProgress() {
            // The normal shape of a double-tap. Neither "execute it" nor "replay a response that does not
            // exist yet" is available, so this has to be its own outcome.
            store.reserve(scope, fingerprint);

            assertThat(store.reserve(scope, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.IN_PROGRESS);
        }

        @Test
        void aFailedOperationReleasesTheReservation() {
            store.reserve(scope, fingerprint);
            store.abandon(scope);

            assertThat(store.reserve(scope, fingerprint).outcome())
                    .as("a retry after a failure must be allowed to run")
                    .isEqualTo(IdempotencyStore.Outcome.PROCEED);
        }

        @Test
        void abandoningLeavesNothingBehind() {
            store.reserve(scope, fingerprint);
            store.abandon(scope);
            assertThat(store.size()).isZero();
        }

        @Test
        void completingIsIdempotentItself() {
            // A worker that records the response twice — a retried outbox delivery, say — must not turn a
            // replayable entry into something else.
            store.reserve(scope, fingerprint);
            store.complete(scope, "{\"id\":\"post-1\"}");
            store.complete(scope, "{\"id\":\"post-1\"}");

            assertThat(store.reserve(scope, fingerprint).storedResponse())
                    .contains("{\"id\":\"post-1\"}");
        }
    }

    @Nested
    @DisplayName("mismatch")
    class Mismatch {

        @Test
        @DisplayName("the same key with a different body is refused, not replayed and not executed")
        void aReusedKeyWithADifferentRequestIsRefused() {
            // Executing would mean the key provided no protection. Replaying would mean answering a
            // question that was not asked. Both are wrong, so this is its own outcome.
            store.reserve(scope, fingerprint);
            store.complete(scope, "{\"id\":\"post-1\"}");

            String different = IdempotencyScope.fingerprint("POST", "/api/v1/posts", "{\"body\":\"other\"}");

            IdempotencyStore.Reservation reused = store.reserve(scope, different);
            assertThat(reused.outcome()).isEqualTo(IdempotencyStore.Outcome.MISMATCH);
            assertThat(reused.storedResponse()).isEmpty();
        }

        @Test
        @DisplayName("a mismatch is detected while the first request is still running")
        void mismatchBeatsInProgress() {
            // The fingerprint is recorded at reservation time rather than at completion, precisely so
            // this case reports the client's bug instead of hiding it behind "in progress".
            store.reserve(scope, fingerprint);

            String different = IdempotencyScope.fingerprint("POST", "/api/v1/posts", "{\"body\":\"other\"}");
            assertThat(store.reserve(scope, different).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.MISMATCH);
        }

        @Test
        void aCompletedEntryStillRemembersItsFingerprint() {
            // complete() must not overwrite the fingerprint, or every post-completion retry would be
            // reported as a mismatch and the replay path would be unreachable.
            store.reserve(scope, fingerprint);
            store.complete(scope, "{}");

            assertThat(store.reserve(scope, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.REPLAY);
        }
    }

    @Nested
    @DisplayName("expiry")
    class Expiry {

        @Test
        @DisplayName("a reservation left by a dead process clears itself")
        void anAbandonedReservationExpires() {
            // Without a short reservation TTL, a process that dies mid-operation leaves the key claimed
            // for the full retention window and every retry is refused.
            store.reserve(scope, fingerprint);

            clock.advance(Duration.ofSeconds(61));

            assertThat(store.reserve(scope, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.PROCEED);
        }

        @Test
        void aReservationSurvivesForItsFullWindow() {
            store.reserve(scope, fingerprint);
            clock.advance(Duration.ofSeconds(59));
            assertThat(store.reserve(scope, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.IN_PROGRESS);
        }

        @Test
        void aCompletedResponseIsReplayableForAtLeastADay() {
            store.reserve(scope, fingerprint);
            store.complete(scope, "{\"id\":\"post-1\"}");

            clock.advance(Duration.ofHours(23));

            assertThat(store.reserve(scope, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.REPLAY);
        }

        @Test
        void aCompletedResponseEventuallyExpires() {
            // It is a replay window, not a permanent response log.
            store.reserve(scope, fingerprint);
            store.complete(scope, "{\"id\":\"post-1\"}");

            clock.advance(Duration.ofHours(25));

            assertThat(store.reserve(scope, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.PROCEED);
        }
    }

    @Nested
    @DisplayName("scoping")
    class Scoping {

        @Test
        void twoAccountsUsingTheSameKeyDoNotSeeEachOther() {
            IdempotencyScope other = new IdempotencyScope(
                    UUID.fromString("018f5b7c-0000-7000-8000-00000000000b"), ROUTE, KEY);

            store.reserve(scope, fingerprint);
            store.complete(scope, "{\"id\":\"alice-post\"}");

            assertThat(store.reserve(other, fingerprint).outcome())
                    .as("Bob must not be served Alice's stored response")
                    .isEqualTo(IdempotencyStore.Outcome.PROCEED);
        }

        @Test
        void theSameKeyOnAnotherRouteIsIndependent() {
            IdempotencyScope other = new IdempotencyScope(ACTOR, "POST /api/v1/reports", KEY);

            store.reserve(scope, fingerprint);
            store.complete(scope, "{\"id\":\"post-1\"}");

            assertThat(store.reserve(other, fingerprint).outcome())
                    .isEqualTo(IdempotencyStore.Outcome.PROCEED);
        }
    }

    @Nested
    @DisplayName("input validation")
    class Validation {

        @Test
        void aMissingFingerprintIsRefused() {
            // Reserving without one would make every later request a mismatch or a false replay,
            // depending on which side the blank landed on.
            assertThatThrownBy(() -> store.reserve(scope, null))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> store.reserve(scope, "  "))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void aNullResponseBodyIsStoredAsEmptyRatherThanFailingTheReplay() {
            store.reserve(scope, fingerprint);
            store.complete(scope, null);

            IdempotencyStore.Reservation replay = store.reserve(scope, fingerprint);
            assertThat(replay.outcome()).isEqualTo(IdempotencyStore.Outcome.REPLAY);
            assertThat(replay.storedResponse()).contains("");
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
