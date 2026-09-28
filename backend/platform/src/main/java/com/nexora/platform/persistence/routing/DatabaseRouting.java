package com.nexora.platform.persistence.routing;

import java.util.function.Supplier;

/**
 * Forces the primary for a block of code.
 *
 * <p>For a read-only transaction whose result must not be stale even by the replica lag the monitor tolerates —
 * typically a read whose result is then <em>cached</em> for longer than the pin window, where a stale value would
 * outlive the lag that produced it (a principal's roles after a revocation, for example). Everything else should
 * let the router decide.
 *
 * <pre>{@code
 * Principal principal = DatabaseRouting.onPrimary(() -> loader.loadFromDatabase(userId));
 * }</pre>
 *
 * <p>A no-op when no replica is configured, so call sites do not need to know whether routing is on. Only affects
 * connections acquired on the calling thread, which is where a transaction's connection is acquired. Nests.
 */
public final class DatabaseRouting {

    private static final ThreadLocal<Integer> FORCED = new ThreadLocal<>();

    private DatabaseRouting() {
    }

    public static <T> T onPrimary(Supplier<T> work) {
        Integer previous = FORCED.get();
        FORCED.set(previous == null ? 1 : previous + 1);
        try {
            return work.get();
        } finally {
            if (previous == null) {
                FORCED.remove();
            } else {
                FORCED.set(previous);
            }
        }
    }

    public static void runOnPrimary(Runnable work) {
        onPrimary(() -> {
            work.run();
            return null;
        });
    }

    /** Whether the current thread is inside {@link #onPrimary}. */
    public static boolean isPrimaryForced() {
        return FORCED.get() != null;
    }
}
