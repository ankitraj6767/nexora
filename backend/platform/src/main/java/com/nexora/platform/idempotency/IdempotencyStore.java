package com.nexora.platform.idempotency;

import java.util.Optional;

/**
 * Reservation and replay for idempotent operations.
 *
 * <h2>This fails CLOSED, and that is the opposite of {@link com.nexora.platform.cache.CachePort}</h2>
 * The cache degrades to the database because a cache miss only costs latency. This cannot: the entire
 * purpose of an idempotency record is to stop a second execution of something with a side effect. If the
 * store is unreachable and the operation runs anyway, the guarantee is silently gone at exactly the
 * moment a client is most likely to be retrying — a network wobble is what produced the retry <em>and</em>
 * what took Redis away.
 *
 * <p>So an outage here surfaces as {@code IDEMPOTENCY_UNAVAILABLE} (503) and the operation does not run.
 * A caller that would rather proceed unprotected must say so explicitly at its own call site; there is no
 * global switch, because the right answer differs per operation and a single flag would be set once and
 * forgotten.
 *
 * <h2>Three outcomes, not two</h2>
 * The subtle one is {@link Outcome#IN_PROGRESS}. Two concurrent requests carrying the same key is the
 * normal shape of a double-tap or a client retrying before the first response arrived, and neither
 * "execute it" nor "replay a response that does not exist yet" is available. Reporting it separately lets
 * the caller answer 503-with-retry rather than guessing.
 */
public interface IdempotencyStore {

    /**
     * Attempts to claim the scope for execution.
     *
     * @param scope       who is doing what
     * @param fingerprint {@link IdempotencyScope#fingerprint} of this request
     * @return what the caller should do next
     * @throws StoreUnavailableException if the decision could not be made. Callers must not proceed.
     */
    Reservation reserve(IdempotencyScope scope, String fingerprint);

    /**
     * Records the response for a claimed scope, so a later retry can be replayed.
     *
     * <p>A failure here is logged and swallowed: the operation has already happened and failing the
     * request would tell the client it did not, which is the one answer guaranteed to be wrong. The cost
     * is that a retry re-executes, which is the pre-existing behaviour without any of this.
     */
    void complete(IdempotencyScope scope, String responseBody);

    /**
     * Releases a claimed scope without recording a response.
     *
     * <p>Called when the operation failed. Without it, a transient failure would leave the key claimed
     * until its TTL and every retry would be told the request is still in progress — turning one failed
     * request into a minutes-long outage for that client, which is precisely the situation idempotency
     * was supposed to help with.
     */
    void abandon(IdempotencyScope scope);

    /** What the caller should do. */
    enum Outcome {

        /** Nothing has run. The caller owns the scope and must call {@code complete} or {@code abandon}. */
        PROCEED,

        /** A completed response exists and is byte-identical in intent. Return it without re-executing. */
        REPLAY,

        /** Another request holds this scope right now. Answer 503 and let the client retry. */
        IN_PROGRESS,

        /**
         * This key was used before with a different request.
         *
         * <p>Answered as {@code 409 IDEMPOTENCY_KEY_REUSED} rather than by executing. Executing would
         * mean the key provided no protection, and replaying would mean answering a question that was not
         * asked.
         */
        MISMATCH
    }

    /**
     * @param outcome what to do
     * @param storedResponse present only for {@link Outcome#REPLAY}
     */
    record Reservation(Outcome outcome, Optional<String> storedResponse) {

        public static Reservation proceed() {
            return new Reservation(Outcome.PROCEED, Optional.empty());
        }

        public static Reservation replay(String storedResponse) {
            return new Reservation(Outcome.REPLAY, Optional.of(storedResponse));
        }

        public static Reservation inProgress() {
            return new Reservation(Outcome.IN_PROGRESS, Optional.empty());
        }

        public static Reservation mismatch() {
            return new Reservation(Outcome.MISMATCH, Optional.empty());
        }
    }

    /** Thrown when the store could not answer. The operation must not run. */
    class StoreUnavailableException extends RuntimeException {
        private static final long serialVersionUID = 1L;

        public StoreUnavailableException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
