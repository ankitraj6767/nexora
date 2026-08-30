package com.nexora.platform.text;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link BoundedRegex}.
 *
 * <h2>The test that is the whole point</h2>
 * {@link Catastrophic#aBackreferenceLoopAbortsInsteadOfHanging()}. Without the budget that assertion
 * does not fail — it stops returning, and the suite hangs. The {@code @Timeout} converts "this
 * implementation is broken" from an infinite wait into a reported failure.
 *
 * <h2>Why the pattern is a backreference and not {@code (a+)+}</h2>
 * The first draft of this class used {@code ^(a+)+$}, on the textbook grounds that nested quantifiers
 * backtrack exponentially. These tests then failed — in three milliseconds, with no abort — because on
 * Java 21 that pattern is only <i>quadratic</i>; the engine's loop optimisations defuse it. Measurements
 * are in {@link BoundedRegex}'s javadoc.
 *
 * <p>{@code ^(a+)+\1$} is the shape that is still exponential, because a backreference cannot be
 * memoised: the engine must re-verify the captured text on every retry. Using it here means these tests
 * assert something true about the JVM this runs on, rather than something true about a blog post. The
 * quadratic patterns are kept below as the <em>other</em> half of the property — they must still be
 * allowed through, or the budget is too tight for real content.
 */
class BoundedRegexTest {

    private MeterRegistry meters;

    @BeforeEach
    void setUp() {
        meters = new SimpleMeterRegistry();
    }

    private BoundedRegex compile(String pattern) {
        return BoundedRegex.compile("test", pattern, meters);
    }

    private double aborts() {
        return meters.find("nexora_regex_aborted_total").counters().stream()
                .mapToDouble(io.micrometer.core.instrument.Counter::count)
                .sum();
    }

    @Nested
    @DisplayName("catastrophic backtracking")
    class Catastrophic {

        /**
         * The exponential shape on Java 21. See the class javadoc for why it is not {@code (a+)+}.
         *
         * <p>Sixteen characters is enough: it costs 263,951 reads unbounded, against a budget of 10,000
         * for an input this short. Kept deliberately small so the test is fast even when it fails.
         */
        private static final String CATASTROPHIC = "^(a+)+\\1$";

        @Test
        @Timeout(value = 10, unit = TimeUnit.SECONDS)
        @DisplayName("a backreference loop aborts instead of running away")
        void aBackreferenceLoopAbortsInsteadOfHanging() {
            BoundedRegex regex = compile(CATASTROPHIC);
            String input = "a".repeat(16) + "b";

            assertThatThrownBy(() -> regex.matches(input))
                    .isInstanceOf(BoundedRegex.BudgetExceededException.class)
                    .hasMessageContaining("abandoned");
        }

        @Test
        @Timeout(value = 20, unit = TimeUnit.SECONDS)
        @DisplayName("the cost does not grow with the input, which is the actual guarantee")
        void alongerInputIsNotProportionallyMoreExpensive() {
            // Unbounded, n=24 is 50 million reads and n=32 would be beyond waiting for. Bounded, both
            // abort after their own budget, so an attacker gains nothing by sending more. This is the
            // property that makes the endpoint safe, as distinct from merely "it returned".
            BoundedRegex regex = compile(CATASTROPHIC);

            for (int n : new int[] {16, 24, 32, 64}) {
                String input = "a".repeat(n) + "b";
                assertThatThrownBy(() -> regex.matches(input))
                        .as("n=%d", n)
                        .isInstanceOf(BoundedRegex.BudgetExceededException.class);
            }
        }

        @Test
        @Timeout(value = 10, unit = TimeUnit.SECONDS)
        void anAbortIsCounted() {
            // An operator has to be able to see that a configured pattern is failing rather than
            // matching nothing, because the two look identical from the outside.
            BoundedRegex regex = compile(CATASTROPHIC);
            try {
                regex.matches("a".repeat(16) + "b");
            } catch (BoundedRegex.BudgetExceededException expected) {
                // asserted below
            }
            assertThat(aborts()).isEqualTo(1.0d);
        }

        @Test
        @Timeout(value = 10, unit = TimeUnit.SECONDS)
        @DisplayName("an abort carries the pattern name and the budget, not the input")
        void theExceptionIsDiagnosableWithoutLeakingContent() {
            BoundedRegex regex = compile(CATASTROPHIC);
            assertThatThrownBy(() -> regex.matches("a".repeat(16) + "b"))
                    .isInstanceOfSatisfying(BoundedRegex.BudgetExceededException.class, e -> {
                        assertThat(e.patternName()).isEqualTo("test");
                        assertThat(e.budget()).isPositive();
                        // The input can be a private message. It must not be in an exception that may
                        // be logged.
                        assertThat(e.getMessage()).doesNotContain("aaa");
                    });
        }

        @Test
        @Timeout(value = 10, unit = TimeUnit.SECONDS)
        @DisplayName("the quadratic patterns Java already defuses are still allowed through")
        void engineMitigatedPatternsAreNotRefused() {
            // The other half of the property. A budget tight enough to catch (a+)+ would reject
            // legitimate patterns, so these must pass — and if a future JVM regresses them back to
            // exponential, this test failing is the signal to lower the budget.
            assertThat(compile("^(a+)+$").matches("a".repeat(28) + "b")).isFalse();
            assertThat(compile("^(a*)*b$").matches("a".repeat(28) + "c")).isFalse();
            assertThat(compile("^(a|ab)+c$").matches("a".repeat(28) + "d")).isFalse();
            assertThat(aborts()).isZero();
        }
    }

    @Nested
    @DisplayName("well-behaved patterns are unaffected")
    class WellBehaved {

        @Test
        void aLinearPatternMatchesNormally() {
            BoundedRegex regex = compile("^[a-z0-9_]{3,30}$");
            assertThat(regex.matches("ankit_raj")).isTrue();
            assertThat(regex.matches("Ankit Raj")).isFalse();
            assertThat(aborts()).isZero();
        }

        @Test
        void findLocatesASubstring() {
            BoundedRegex regex = compile("nexora");
            assertThat(regex.find("welcome to nexora today")).isTrue();
            assertThat(regex.find("welcome today")).isFalse();
        }

        @Test
        void firstMatchReturnsTheMatchedText() {
            BoundedRegex regex = compile("[0-9]+");
            assertThat(regex.firstMatch("order 12 then 34")).contains("12");
            assertThat(regex.firstMatch("no digits")).isEmpty();
        }

        @Test
        void allMatchesCollectsUpToTheLimit() {
            BoundedRegex regex = compile("[0-9]+");
            assertThat(regex.allMatches("1 2 3 4 5", 3)).containsExactly("1", "2", "3");
            assertThat(regex.allMatches("1 2", 10)).containsExactly("1", "2");
        }

        @Test
        @Timeout(value = 10, unit = TimeUnit.SECONDS)
        @DisplayName("a pattern that can match the empty string terminates")
        void zeroWidthMatchesDoNotSpin() {
            // Without the explicit advance in allMatches this loop reports `limit` empty matches for
            // any input at all, and for a large limit it does so slowly.
            BoundedRegex regex = compile("x*");
            assertThat(regex.allMatches("abc", 100)).isNotEmpty().hasSizeLessThan(100);
        }

        @Test
        void aLongButLinearInputStaysWithinBudget() {
            // 20k characters against a linear pattern. Confirms READS_PER_CHARACTER is generous enough
            // that ordinary content is never refused — the failure this guards against is a budget so
            // tight that legitimate posts start being rejected.
            BoundedRegex regex = compile("[a-z]+");
            assertThat(regex.find("z".repeat(20_000))).isTrue();
            assertThat(aborts()).isZero();
        }
    }

    @Nested
    @DisplayName("input limits")
    class InputLimits {

        @Test
        void anOverlongInputIsRefusedRatherThanTruncated() {
            // Truncating would change the answer for a deny-list: content placed past the cut-off is
            // exactly what somebody evading one would put there.
            BoundedRegex regex = compile("nexora");
            String tooLong = "a".repeat(64 * 1024 + 1);

            assertThatThrownBy(() -> regex.find(tooLong))
                    .isInstanceOf(BoundedRegex.BudgetExceededException.class)
                    .hasMessageContaining("ceiling");
        }

        @Test
        void exactlyTheCeilingIsAccepted() {
            BoundedRegex regex = compile("nexora");
            assertThat(regex.find("a".repeat(64 * 1024))).isFalse();
        }

        @Test
        void aNullInputIsRejectedExplicitly() {
            BoundedRegex regex = compile("x");
            assertThatThrownBy(() -> regex.matches(null))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void anEmptyInputIsFine() {
            assertThat(compile("^$").matches("")).isTrue();
        }

        @Test
        void allMatchesRequiresAPositiveLimit() {
            BoundedRegex regex = compile("x");
            assertThatThrownBy(() -> regex.allMatches("xxx", 0))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Nested
    @DisplayName("compilation")
    class Compilation {

        @ParameterizedTest
        @ValueSource(strings = {"(unclosed", "[z-a]", "*", "(?<bad", "\\"})
        void aMalformedPatternFailsAtCompileTimeNotAtFirstUse(String pattern) {
            // Thrown here so a bad configured pattern is a startup failure, rather than a 500 on
            // whichever request first happens to reach it.
            assertThatThrownBy(() -> compile(pattern))
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("does not compile");
        }

        @Test
        @DisplayName("the compile failure does not echo the pattern text")
        void compileFailuresDoNotLeakThePattern() {
            // An operator-supplied pattern can contain anything, including something pasted in by
            // mistake. The message names the pattern's identifier, not its body.
            assertThatThrownBy(() -> BoundedRegex.compile("deny-list", "(secret-looking-thing", meters))
                    .hasMessageContaining("deny-list")
                    .hasMessageNotContaining("secret-looking-thing");
        }

        @Test
        void aNamelessOrEmptyPatternIsRefused() {
            assertThatThrownBy(() -> BoundedRegex.compile("", "x", meters))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> BoundedRegex.compile("n", "", meters))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> BoundedRegex.compile("n", null, meters))
                    .isInstanceOf(IllegalArgumentException.class);
        }

        @Test
        void theNameIsAvailableForLogging() {
            assertThat(BoundedRegex.compile("link-shape", "https?://.+", meters).name())
                    .isEqualTo("link-shape");
        }

        @Test
        @DisplayName("case sensitivity is not switched on behind the author's back")
        void caseSensitivityIsLeftToThePattern() {
            // A global CASE_INSENSITIVE would silently change the meaning of every character class in
            // an operator-supplied pattern.
            assertThat(compile("nexora").find("NEXORA")).isFalse();
            assertThat(compile("(?i)nexora").find("NEXORA")).isTrue();
        }
    }
}
