package com.nexora.posts.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.SplittableRandom;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

/** The unique-viewer sketch: accurate enough, idempotent, and holding nothing but registers. */
class ViewerSketchTest {

    /** Well-mixed 64-bit values, standing in for keyed viewer hashes. */
    private static long[] hashes(int count, long seed) {
        SplittableRandom random = new SplittableRandom(seed);
        long[] values = new long[count];
        for (int i = 0; i < count; i++) {
            values[i] = random.nextLong();
        }
        return values;
    }

    @Test
    @DisplayName("empty is zero; small counts are exact")
    void smallCountsExact() {
        assertThat(ViewerSketch.empty().estimate()).isZero();
        for (int n : new int[]{1, 2, 5, 12}) {
            ViewerSketch sketch = ViewerSketch.empty();
            for (long hash : hashes(n, n)) {
                sketch.add(hash);
            }
            assertThat(sketch.estimate()).as("n=%d", n).isEqualTo(n);
        }
        // Linear counting corrects for register collisions statistically, so at tens it is near, not always exact:
        // measured over many independent sketches rather than asserted of one.
        int trials = 500;
        int outside = 0;
        double absoluteError = 0;
        for (int seed = 0; seed < trials; seed++) {
            ViewerSketch forty = ViewerSketch.empty();
            for (long hash : hashes(40, 1_000L + seed)) {
                forty.add(hash);
            }
            long estimate = forty.estimate();
            absoluteError += Math.abs(estimate - 40);
            if (Math.abs(estimate - 40) > 2) {
                outside++;
            }
        }
        assertThat(absoluteError / trials).isLessThan(1.5);
        assertThat(outside).isLessThan(trials * 3 / 100);
    }

    @Test
    @DisplayName("large counts land within a few percent")
    void largeCountsClose() {
        for (int n : new int[]{1_000, 10_000, 200_000}) {
            ViewerSketch sketch = ViewerSketch.empty();
            for (long hash : hashes(n, 7L * n)) {
                sketch.add(hash);
            }
            assertThat((double) sketch.estimate()).as("n=%d", n).isCloseTo(n, within(n * 0.08));
        }
    }

    @Test
    @DisplayName("adding the same viewer again changes nothing — a replayed batch cannot inflate uniques")
    void idempotent() {
        ViewerSketch sketch = ViewerSketch.empty();
        long[] viewers = hashes(500, 3);
        for (long hash : viewers) {
            sketch.add(hash);
        }
        long before = sketch.estimate();
        byte[] registers = sketch.toBytes();
        for (long hash : viewers) {
            assertThat(sketch.add(hash)).isFalse();
        }
        assertThat(sketch.estimate()).isEqualTo(before);
        assertThat(sketch.toBytes()).isEqualTo(registers);
    }

    @Test
    @DisplayName("round-trips through bytes; a corrupt stored value starts empty rather than failing")
    void bytes() {
        ViewerSketch sketch = ViewerSketch.empty();
        for (long hash : hashes(300, 11)) {
            sketch.add(hash);
        }
        ViewerSketch restored = ViewerSketch.fromBytes(sketch.toBytes());
        assertThat(restored.estimate()).isEqualTo(sketch.estimate());
        assertThat(restored.toBytes()).hasSize(ViewerSketch.REGISTERS);

        assertThat(ViewerSketch.fromBytes(new byte[7]).estimate()).isZero();
        assertThat(ViewerSketch.fromBytes(null).estimate()).isZero();
    }
}
