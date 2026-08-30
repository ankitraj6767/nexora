package com.nexora.platform.idempotency;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * An in-process {@link IdempotencyStore} for unit tests and single-process development.
 *
 * <h2>Correct only for one process, and loudly so</h2>
 * Idempotency across a load balancer requires shared state. With two instances each holding its own map,
 * a retry that lands on the other instance executes — so this provides no guarantee at all in any
 * deployment that has a second replica. {@link IdempotencyConfiguration} therefore warns on every boot
 * when it is selected, and it is never the default.
 *
 * <h2>Why it exists</h2>
 * The state machine in {@link IdempotencyStore} has four outcomes and two TTLs, and the transitions
 * between them are the whole contract. Asserting them against Redis needs either sleeps — forbidden by
 * {@code docs/testing/TEST_STRATEGY.md} §14 — or a clock Redis does not have. Here the clock is injected,
 * so reservation expiry is tested by moving it.
 */
public class InMemoryIdempotencyStore implements IdempotencyStore {

    private static final Duration IN_PROGRESS_TTL = Duration.ofSeconds(60);
    private static final Duration COMPLETED_TTL = Duration.ofHours(24);

    private final Map<String, Entry> entries = new ConcurrentHashMap<>();
    private final Clock clock;

    public InMemoryIdempotencyStore(Clock clock) {
        this.clock = clock;
    }

    @Override
    public synchronized Reservation reserve(IdempotencyScope scope, String fingerprint) {
        if (fingerprint == null || fingerprint.isBlank()) {
            throw new IllegalArgumentException("fingerprint is required");
        }
        String key = scope.storageKey();
        Entry existing = live(key);

        if (existing == null) {
            entries.put(key, new Entry(false, fingerprint, null,
                    clock.instant().plus(IN_PROGRESS_TTL)));
            return Reservation.proceed();
        }
        if (!existing.fingerprint().equals(fingerprint)) {
            return Reservation.mismatch();
        }
        if (existing.done()) {
            return Reservation.replay(existing.body() == null ? "" : existing.body());
        }
        return Reservation.inProgress();
    }

    @Override
    public synchronized void complete(IdempotencyScope scope, String responseBody) {
        String key = scope.storageKey();
        Entry existing = entries.get(key);
        // Keeps the reservation's fingerprint. Replacing it would break the mismatch check for every
        // later retry, which is the one thing a completed entry still has to be able to answer.
        String fingerprint = existing == null ? "" : existing.fingerprint();
        entries.put(key, new Entry(true, fingerprint,
                responseBody == null ? "" : responseBody,
                clock.instant().plus(COMPLETED_TTL)));
    }

    @Override
    public synchronized void abandon(IdempotencyScope scope) {
        entries.remove(scope.storageKey());
    }

    private Entry live(String key) {
        Entry entry = entries.get(key);
        if (entry == null) {
            return null;
        }
        if (!entry.expiresAt().isAfter(clock.instant())) {
            entries.remove(key);
            return null;
        }
        return entry;
    }

    /** Visible for tests asserting nothing was retained. */
    public int size() {
        return entries.size();
    }

    private record Entry(boolean done, String fingerprint, String body, Instant expiresAt) {
    }

    /** Reads an entry without affecting it. For assertions only. */
    public Optional<String> peek(IdempotencyScope scope) {
        Entry entry = live(scope.storageKey());
        return entry == null || !entry.done() ? Optional.empty() : Optional.ofNullable(entry.body());
    }
}
