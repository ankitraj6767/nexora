package com.nexora.search.domain;

import com.nexora.search.api.SearchAvailability;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.CannotCreateTransactionException;

import java.time.Clock;
import java.time.Duration;

/**
 * A small in-memory health indicator for search, fed by {@link SearchService}'s index queries.
 *
 * <h2>The rule</h2>
 * Outcomes are counted in six ten-second buckets, so the window is the last minute. Search is <b>degraded</b> while
 * that window holds at least {@value #MIN_FAILURES} infrastructure failures <em>and</em> they are at least half of
 * the outcomes in it. The floor stops one timed-out query on a quiet instance from flipping the status; the ratio
 * stops a steady trickle of failures under heavy, mostly successful traffic from reporting an outage that users are
 * not seeing. It recovers by itself: once failures age out of the window, or successes outnumber them, it clears.
 *
 * <h2>What counts as a failure</h2>
 * Only the database being unreachable, out of connections, or timing out ({@link #isInfrastructureFailure}) — the
 * same exception families {@code ProblemMapper} maps to {@code 503 SEARCH_UNAVAILABLE}. A validation error, a rate
 * limit or a bug is not "search is down" and is not recorded at all.
 *
 * <h2>Scope</h2>
 * Per process, in memory, no dependency of its own: {@code /meta/status} on this instance reports what this
 * instance's search queries are doing. A restart forgets the window, which is correct — it has no observations yet.
 */
@Component
public class SearchHealth implements SearchAvailability {

    private static final Logger log = LoggerFactory.getLogger(SearchHealth.class);

    /** Failures needed in the window before search can read as degraded. */
    static final int MIN_FAILURES = 3;

    static final Duration WINDOW = Duration.ofSeconds(60);

    private static final int BUCKETS = 6;
    private static final long BUCKET_MILLIS = WINDOW.toMillis() / BUCKETS;

    private final Clock clock;
    private final long[] bucketSlot = new long[BUCKETS];
    private final int[] failures = new int[BUCKETS];
    private final int[] successes = new int[BUCKETS];
    private boolean lastReportedDegraded;

    public SearchHealth(Clock clock) {
        this.clock = clock;
        java.util.Arrays.fill(bucketSlot, Long.MIN_VALUE);
    }

    /** A search-index query completed. */
    public void recordSuccess() {
        record(false);
    }

    /** A search-index query failed with an infrastructure failure. Anything else should not be recorded. */
    public void recordFailure() {
        record(true);
    }

    @Override
    public boolean degraded() {
        long now = clock.millis();
        long currentSlot = Math.floorDiv(now, BUCKET_MILLIS);
        int failed = 0;
        int total = 0;
        synchronized (this) {
            for (int i = 0; i < BUCKETS; i++) {
                // Within the window. Compared this way round so the never-used sentinel cannot overflow.
                if (bucketSlot[i] > currentSlot - BUCKETS) {
                    failed += failures[i];
                    total += failures[i] + successes[i];
                }
            }
        }
        boolean degraded = failed >= MIN_FAILURES && failed * 2 >= total;
        logTransition(degraded, failed, total);
        return degraded;
    }

    /**
     * Whether a throwable, or anything in its cause chain, is the database being unavailable rather than a problem
     * with the request.
     */
    public static boolean isInfrastructureFailure(Throwable error) {
        for (Throwable current = error; current != null; current = current.getCause()) {
            if (current instanceof DataAccessResourceFailureException
                    || current instanceof TransientDataAccessException
                    || current instanceof CannotCreateTransactionException
                    || current instanceof java.sql.SQLTransientException
                    || current instanceof java.sql.SQLRecoverableException) {
                return true;
            }
            if (current.getCause() == current) {
                break;
            }
        }
        return false;
    }

    private void record(boolean failed) {
        long slot = Math.floorDiv(clock.millis(), BUCKET_MILLIS);
        int index = (int) Math.floorMod(slot, (long) BUCKETS);
        synchronized (this) {
            if (bucketSlot[index] != slot) {
                // The bucket last held a slot a full window ago; its counts have aged out.
                bucketSlot[index] = slot;
                failures[index] = 0;
                successes[index] = 0;
            }
            if (failed) {
                failures[index]++;
            } else {
                successes[index]++;
            }
        }
    }

    private void logTransition(boolean degraded, int failed, int total) {
        boolean changed;
        synchronized (this) {
            changed = degraded != lastReportedDegraded;
            lastReportedDegraded = degraded;
        }
        if (!changed) {
            return;
        }
        if (degraded) {
            log.warn("Search reported degraded: {} of {} index queries failed in the last {}s",
                    failed, total, WINDOW.toSeconds());
        } else {
            log.info("Search no longer degraded ({} of {} index queries failed in the last {}s)",
                    failed, total, WINDOW.toSeconds());
        }
    }
}
