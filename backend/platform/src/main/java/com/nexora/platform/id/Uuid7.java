package com.nexora.platform.id;

import java.security.SecureRandom;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

/**
 * UUIDv7 generator (RFC 9562 §5.7).
 *
 * <p>Every primary key in Nexora is a UUIDv7 generated here. The rationale, alternatives and
 * trade-offs are recorded in {@code docs/architecture/adr/0006-uuidv7-identifiers.md}. In short:
 *
 * <ul>
 *   <li><b>Time-ordered</b> — a 48-bit millisecond prefix means inserts land at the right edge of a
 *       B-tree instead of scattering across it, which is the difference between healthy and
 *       fragmented indexes on a write-heavy social schema.</li>
 *   <li><b>Unguessable</b> — 74 bits of randomness. No enumeration, no volume leak.</li>
 *   <li><b>Coordination-free</b> — no worker id, no sequence, safe across processes and regions.</li>
 *   <li><b>Available before persistence</b> — which is what lets an aggregate and its outbox event
 *       share a transaction (see {@code adr/0008-transactional-outbox.md}).</li>
 * </ul>
 *
 * <h2>Layout</h2>
 * <pre>
 *  0                   1                   2                   3
 *  0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
 * +-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
 * |                    unix_ts_ms (48 bits)                       |
 * +-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
 * | ver (4) |    rand_a (12)    |var(2)|     rand_b (62 bits)      |
 * +-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
 * </pre>
 *
 * <h2>Monotonicity within a millisecond</h2>
 * Two ids generated in the same millisecond must still order correctly, otherwise a cursor built
 * from {@code (createdAt, id)} could skip or duplicate a row. We use the "replace left-most random
 * bits with an increased counter" method from RFC 9562 §6.2: {@code rand_a} is seeded randomly on
 * the first call in a millisecond and incremented on each subsequent call. If {@code rand_a}
 * would overflow (more than ~4096 ids in one millisecond from one process) we spin to the next
 * millisecond rather than emit a non-monotonic id.
 *
 * <p>A backwards clock step is tolerated by holding the last observed timestamp: ids stay
 * monotonic even if the wall clock moves back, which matters because NTP corrections happen.
 *
 * <p>Thread-safe and lock-free via a single {@link AtomicReference} CAS over an immutable state
 * record.
 */
public final class Uuid7 {

    private static final SecureRandom RANDOM = newSecureRandom();

    /** {@code rand_a} is 12 bits: values 0..4095. */
    private static final int RAND_A_MASK = 0x0FFF;

    private static final AtomicReference<State> STATE =
            new AtomicReference<>(new State(Long.MIN_VALUE, 0));

    private Uuid7() {
    }

    /** Generates a new time-ordered UUIDv7 using the system clock. */
    public static UUID generate() {
        return generate(System.currentTimeMillis());
    }

    /**
     * Generates a UUIDv7 for an explicit epoch-millisecond value.
     *
     * <p>Used by tests (with an injected {@link java.time.Clock}) so that ordering assertions are
     * deterministic. Production code calls {@link #generate()}.
     */
    public static UUID generate(long epochMilli) {
        if (epochMilli < 0) {
            throw new IllegalArgumentException("epochMilli must not be negative: " + epochMilli);
        }

        long timestamp;
        int randA;

        while (true) {
            State current = STATE.get();

            if (epochMilli > current.lastTimestamp()) {
                // A fresh millisecond: seed rand_a randomly so ids are not predictable across
                // millisecond boundaries.
                timestamp = epochMilli;
                randA = RANDOM.nextInt(RAND_A_MASK + 1);
            } else {
                // Same millisecond, or the clock moved backwards. Either way, stay on the last
                // observed timestamp and increment the counter so ordering is preserved.
                timestamp = current.lastTimestamp();
                randA = current.lastRandA() + 1;
                if (randA > RAND_A_MASK) {
                    // More than 4096 ids in one millisecond from this process. Advance to the next
                    // millisecond rather than wrap (which would break monotonicity).
                    timestamp = current.lastTimestamp() + 1;
                    randA = RANDOM.nextInt(RAND_A_MASK + 1);
                }
            }

            if (STATE.compareAndSet(current, new State(timestamp, randA))) {
                break;
            }
        }

        long msb = (timestamp & 0x0000_FFFF_FFFF_FFFFL) << 16   // 48-bit timestamp
                | 0x7000L                                        // version 7
                | (randA & RAND_A_MASK);                         // 12 bits of rand_a

        long lsb = (RANDOM.nextLong() & 0x3FFF_FFFF_FFFF_FFFFL)  // clear the top 2 bits
                | 0x8000_0000_0000_0000L;                        // RFC 4122 variant (10)

        return new UUID(msb, lsb);
    }

    /**
     * Extracts the embedded creation instant.
     *
     * <p>Useful for debugging and for asserting ordering in tests. Never used for authorization or
     * for business logic — a client-supplied id must never be trusted as a timestamp.
     *
     * @throws IllegalArgumentException if the value is not a version-7 UUID
     */
    public static Instant timestampOf(UUID uuid) {
        if (uuid.version() != 7) {
            throw new IllegalArgumentException("Not a UUIDv7: " + uuid);
        }
        return Instant.ofEpochMilli(uuid.getMostSignificantBits() >>> 16);
    }

    /** True when the value is a well-formed version-7, RFC 4122 variant UUID. */
    public static boolean isUuid7(UUID uuid) {
        return uuid != null && uuid.version() == 7 && uuid.variant() == 2;
    }

    private static SecureRandom newSecureRandom() {
        try {
            // Non-blocking on Linux; avoids stalling on a starved entropy pool at startup.
            return SecureRandom.getInstance("NativePRNGNonBlocking");
        } catch (Exception e) {
            return new SecureRandom();
        }
    }

    private record State(long lastTimestamp, int lastRandA) {
    }
}
