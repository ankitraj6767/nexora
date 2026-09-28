package com.nexora.posts.domain;

import java.util.Arrays;

/**
 * A HyperLogLog sketch of distinct viewers, for {@code posts_post.unique_viewer_count}.
 *
 * <h2>Why a sketch and not a set</h2>
 * "Unique viewers" over a post's lifetime needs to know, for every future view, whether that viewer was already
 * counted. A set of viewer ids would answer that and would also be a permanent list of who looked at what — the
 * record {@code feed_seen_marker}'s seven-day retention exists to avoid keeping. A sketch answers the cardinality
 * question and nothing else: it stores 1024 small integers, cannot be enumerated, and adding the same viewer twice
 * changes nothing, which also makes a replayed batch harmless to this half of the count.
 *
 * <p>The inputs are keyed hashes ({@link PostImpressionService} derives them with an HMAC under a server key), so
 * somebody holding only the database cannot even test "did this account view this post" by recomputing a hash.
 *
 * <h2>Accuracy</h2>
 * {@code p = 10}: standard error about {@code 1.04 / sqrt(1024) ≈ 3.3%} at large counts. Small counts use linear
 * counting and are close to exact, which is where an author notices ("12 viewers", not "about 12").
 *
 * <p>Pure: no I/O, no clock. Not thread-safe; one instance per post per batch.
 */
public final class ViewerSketch {

    static final int PRECISION = 10;
    static final int REGISTERS = 1 << PRECISION;

    private final byte[] registers;

    private ViewerSketch(byte[] registers) {
        this.registers = registers;
    }

    public static ViewerSketch empty() {
        return new ViewerSketch(new byte[REGISTERS]);
    }

    /**
     * Restores a stored sketch. A null or wrongly sized value starts empty rather than failing the batch — the
     * estimate is then an undercount that heals as viewers arrive, which is better than blocking every count.
     */
    public static ViewerSketch fromBytes(byte[] stored) {
        if (stored == null || stored.length != REGISTERS) {
            return empty();
        }
        return new ViewerSketch(Arrays.copyOf(stored, REGISTERS));
    }

    public byte[] toBytes() {
        return Arrays.copyOf(registers, REGISTERS);
    }

    /** Adds one 64-bit hash. @return whether any register changed */
    public boolean add(long hash) {
        int index = (int) (hash >>> (64 - PRECISION));
        long rest = hash << PRECISION;
        // Rank of the first set bit in the remaining 54 bits, 1-based; all-zero ranks at 55.
        int rank = rest == 0 ? (64 - PRECISION + 1) : Long.numberOfLeadingZeros(rest) + 1;
        if (rank > registers[index]) {
            registers[index] = (byte) rank;
            return true;
        }
        return false;
    }

    /** The cardinality estimate, rounded. Zero for an empty sketch. */
    public long estimate() {
        double sum = 0;
        int zeros = 0;
        for (byte register : registers) {
            sum += Math.pow(2, -register);
            if (register == 0) {
                zeros++;
            }
        }
        double m = REGISTERS;
        double alpha = 0.7213 / (1 + 1.079 / m);
        double raw = alpha * m * m / sum;
        if (raw <= 2.5 * m && zeros > 0) {
            // Linear counting: accurate in the small range, where raw HyperLogLog is biased high.
            return Math.round(m * Math.log(m / zeros));
        }
        // 64-bit hashes need no large-range correction at any cardinality a post will see.
        return Math.round(raw);
    }
}
