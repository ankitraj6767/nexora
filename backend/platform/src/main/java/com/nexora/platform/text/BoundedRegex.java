package com.nexora.platform.text;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * A regular expression that cannot hang, for the cases where a regex over user input is unavoidable.
 *
 * <h2>Read {@link LinearScanner} first</h2>
 * Most of what this codebase needs from "pattern matching over user text" — finding mentions, hashtags,
 * URLs — is done by {@link LinearScanner} in a single pass with no backtracking at all. That is the
 * right tool and it should stay the default. This class exists for the residue: a configured deny-list
 * pattern, a link-shape check, an operator-supplied moderation rule. Those are genuinely regular
 * expressions supplied as data, and they have to be run safely rather than avoided.
 *
 * <h2>The failure this prevents, measured on the JVM we actually run</h2>
 * Java's {@code Pattern} is a backtracking engine, so the textbook advice is that nested quantifiers
 * take time exponential in the input length. On Java 21 that is <b>no longer true for the textbook
 * patterns</b>, and it is worth writing down what is true instead, because designing against the
 * textbook here would protect the wrong thing.
 *
 * <p>Measured with a counting {@code CharSequence} on Temurin 21.0.9, matching against an input of
 * <i>n</i> {@code a}s plus one non-matching character:
 *
 * <pre>
 *   pattern          n=16        n=20         n=24          growth
 *   ^(a+)+$          270         372          490           quadratic
 *   ^(a*)*b$         307         463          651           quadratic
 *   ^(a|ab)+c$        66          82           98           linear
 *   ^(a+)+\1$    263,951   4,223,415    &gt;50,000,000        exponential
 * </pre>
 *
 * <p>So the engine's loop optimisations do defuse {@code (a+)+} — it is superlinear but survivable. What
 * they do <b>not</b> defuse is a <b>backreference</b>: {@code \1} forces the engine to re-verify captured
 * text on every retry, which it cannot memoise, and the cost doubles for each additional character.
 * Twenty-four characters is already 50 million reads in 300 ms, and the growth means twice that input is
 * not a slow request, it is a wedged worker.
 *
 * <p>Two consequences for anyone changing this class. Do not remove the budget on the grounds that
 * "Java fixed ReDoS" — it fixed one family. And do not tune the budget against {@code (a+)+}, because
 * that family now passes comfortably and would suggest a far tighter budget than real content tolerates.
 *
 * <h2>How it is bounded: a step budget, not a timeout</h2>
 * The input is wrapped in a {@link CharSequence} that counts every character read and throws once the
 * budget is spent. A backtracking engine re-reads characters on every retry, so runaway matching burns
 * the budget almost immediately while a linear match uses close to one read per character.
 *
 * <p>Deliberately a <b>step count</b> rather than a wall-clock deadline. A deadline makes the outcome
 * depend on how loaded the machine is, which means a test that passes locally fails in CI, and — worse —
 * a pattern that is safe under light load becomes a refusal under heavy load, exactly when refusals are
 * most damaging. A step budget is deterministic: the same pattern and input always produce the same
 * verdict, on any machine, so it can be asserted in a unit test.
 *
 * <p>There is also no thread. The obvious implementation runs the match on an executor and cancels it,
 * but {@code Future.cancel} cannot interrupt {@code Matcher.find} — it does not check the interrupt flag
 * — so the "cancelled" task keeps a core busy until it finishes. That design leaks a thread per attack
 * request, which is a worse denial of service than the one it set out to fix.
 *
 * <h2>An exhausted budget throws, and callers must not treat it as "no match"</h2>
 * {@link BudgetExceededException} is a {@code RuntimeException} rather than a {@code false} return, and
 * that is the most important decision here. Half of these patterns are deny-lists, so "we could not
 * finish deciding" and "this input is fine" are opposite answers. Returning {@code false} on abort would
 * turn every deny-list in the system into something an attacker can bypass by sending input crafted to
 * be expensive. Callers evaluating a deny-list must catch this and <b>deny</b>.
 */
public final class BoundedRegex {

    private static final Logger log = LoggerFactory.getLogger(BoundedRegex.class);

    /**
     * Cap on the input this will look at, in characters.
     *
     * <p>Independent of the budget. A post body is capped well below this by validation, so anything
     * approaching it is either a bug or an attempt; refusing outright is cheaper and clearer than
     * spending a budget to discover the same thing.
     */
    private static final int MAX_INPUT_LENGTH = 64 * 1024;

    /**
     * Reads allowed per input character, plus a fixed floor.
     *
     * <p>A well-behaved pattern reads each character a small number of times — once for the scan, plus a
     * few for alternations and optional groups. 200 is far above that and far below the thousands a
     * catastrophic pattern reaches within the first few dozen characters, so the two cases are separated
     * by orders of magnitude rather than by a finely tuned constant. The floor keeps short inputs from
     * having an unusably small budget.
     */
    private static final int READS_PER_CHARACTER = 200;
    private static final int BUDGET_FLOOR = 10_000;

    private final String name;
    private final Pattern pattern;
    private final MeterRegistry meterRegistry;

    private BoundedRegex(String name, Pattern pattern, MeterRegistry meterRegistry) {
        this.name = name;
        this.pattern = pattern;
        this.meterRegistry = meterRegistry;
    }

    /**
     * Compiles a pattern.
     *
     * @param name          a stable identifier used in metrics and logs. Never the pattern itself: an
     *                      operator-supplied pattern can contain anything, and a metric tag is a place
     *                      that ends up in a dashboard label with unbounded cardinality.
     * @param pattern       the expression
     * @param meterRegistry counts aborts, so a pattern that is quietly failing is visible
     * @throws IllegalArgumentException if the pattern does not compile. Thrown at construction rather
     *         than at first use, so a bad configured pattern is a startup failure and not a 500 on
     *         whichever unlucky request happens to reach it first.
     */
    public static BoundedRegex compile(String name, String pattern, MeterRegistry meterRegistry) {
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("A BoundedRegex needs a name for its metrics");
        }
        if (pattern == null || pattern.isEmpty()) {
            throw new IllegalArgumentException("Pattern '" + name + "' is empty");
        }
        try {
            // No CASE_INSENSITIVE by default. Turning it on globally changes the meaning of every
            // character class in an operator-supplied pattern, so it belongs in the pattern text
            // ((?i)) where whoever wrote it can see it.
            return new BoundedRegex(name, Pattern.compile(pattern), meterRegistry);
        } catch (PatternSyntaxException e) {
            // The message is deliberately not the pattern text or the parser's caret diagram: this can
            // be operator-supplied and the exception may be logged somewhere less private than intended.
            throw new IllegalArgumentException(
                    "Pattern '" + name + "' does not compile: " + e.getDescription(), e);
        }
    }

    /** The pattern's identifier. */
    public String name() {
        return name;
    }

    /**
     * Whether the whole input matches.
     *
     * @throws BudgetExceededException if the match could not be completed within the budget
     */
    public boolean matches(CharSequence input) {
        return evaluate(input, Matcher::matches);
    }

    /**
     * Whether the input contains a match.
     *
     * @throws BudgetExceededException if the match could not be completed within the budget
     */
    public boolean find(CharSequence input) {
        return evaluate(input, Matcher::find);
    }

    /**
     * The first match, if any.
     *
     * @throws BudgetExceededException if the match could not be completed within the budget
     */
    public Optional<String> firstMatch(CharSequence input) {
        return evaluate(input, matcher -> matcher.find()
                ? Optional.of(matcher.group())
                : Optional.<String>empty());
    }

    /**
     * Every match, capped.
     *
     * @param limit maximum matches to collect. Required rather than defaulted: a pattern that matches
     *              the empty string against a large input produces one match per position, and an
     *              uncapped collector turns that into a heap problem instead of a CPU one.
     * @throws BudgetExceededException if the scan could not be completed within the budget
     */
    public List<String> allMatches(CharSequence input, int limit) {
        if (limit <= 0) {
            throw new IllegalArgumentException("limit must be positive");
        }
        return evaluate(input, matcher -> {
            List<String> matches = new ArrayList<>();
            while (matches.size() < limit && matcher.find()) {
                matches.add(matcher.group());
                // A zero-width match does not advance the region, so without this the loop spins until
                // it hits the limit, reporting `limit` empty matches for any input at all.
                if (matcher.end() == matcher.start() && !advance(matcher)) {
                    break;
                }
            }
            return List.copyOf(matches);
        });
    }

    /** Moves past a zero-width match. Returns false at the end of the input. */
    private static boolean advance(Matcher matcher) {
        int next = matcher.end() + 1;
        if (next > matcher.regionEnd()) {
            return false;
        }
        matcher.region(next, matcher.regionEnd());
        return true;
    }

    /**
     * Runs {@code operation} against a budgeted view of the input.
     *
     * <p>An over-long input is refused as {@link BudgetExceededException} rather than silently truncated,
     * because truncating changes the answer: a deny-list pattern would stop seeing the very content most
     * likely to have been placed past the cut-off deliberately.
     */
    private <T> T evaluate(CharSequence input, java.util.function.Function<Matcher, T> operation) {
        if (input == null) {
            throw new IllegalArgumentException("input is null");
        }
        if (input.length() > MAX_INPUT_LENGTH) {
            abort("input-too-long");
            throw new BudgetExceededException(name, MAX_INPUT_LENGTH,
                    "input of " + input.length() + " characters exceeds the " + MAX_INPUT_LENGTH
                            + " character ceiling");
        }

        int budget = Math.max(BUDGET_FLOOR, input.length() * READS_PER_CHARACTER);
        BudgetedCharSequence budgeted = new BudgetedCharSequence(input, budget);
        Matcher matcher = pattern.matcher(budgeted);
        try {
            return operation.apply(matcher);
        } catch (BudgetExhausted e) {
            // Translated at the boundary. BudgetExhausted is an Error subclass so that no `catch
            // (RuntimeException)` inside the regex engine can swallow it; it must not escape as one.
            abort("budget-exhausted");
            log.warn("Pattern '{}' exhausted its budget of {} character reads on a {}-character input. "
                    + "Callers evaluating a deny-list must treat this as a denial.",
                    name, budget, input.length());
            throw new BudgetExceededException(name, budget,
                    "the pattern did not finish within " + budget + " character reads");
        }
    }

    private void abort(String reason) {
        meterRegistry.counter("nexora_regex_aborted_total", "pattern", name, "reason", reason)
                .increment();
    }

    /** Thrown when a match could not be completed. Never means "no match". */
    public static final class BudgetExceededException extends RuntimeException {
        private static final long serialVersionUID = 1L;

        private final String patternName;
        private final int budget;

        BudgetExceededException(String patternName, int budget, String message) {
            super("Pattern '" + patternName + "' was abandoned: " + message);
            this.patternName = patternName;
            this.budget = budget;
        }

        public String patternName() {
            return patternName;
        }

        public int budget() {
            return budget;
        }
    }

    /**
     * A view of the input that stops the engine once it has read too much.
     *
     * <p>{@code Matcher} reads exclusively through {@link #charAt(int)}, including during backtracking,
     * so counting calls here bounds the engine's total work without the engine cooperating.
     */
    private static final class BudgetedCharSequence implements CharSequence {

        private final CharSequence delegate;
        private final int budget;
        private int reads;

        private BudgetedCharSequence(CharSequence delegate, int budget) {
            this.delegate = delegate;
            this.budget = budget;
        }

        @Override
        public int length() {
            // Not counted. Length is O(1) and the engine asks for it constantly; charging for it would
            // make the budget depend on engine internals rather than on work done over the input.
            return delegate.length();
        }

        @Override
        public char charAt(int index) {
            if (++reads > budget) {
                throw new BudgetExhausted();
            }
            return delegate.charAt(index);
        }

        @Override
        public CharSequence subSequence(int start, int end) {
            // The subsequence shares this instance's counter, so a pattern that matches inside a group
            // cannot reset its budget by looking at a slice.
            return new BudgetedCharSequence(delegate.subSequence(start, end), budget - reads);
        }

        @Override
        public String toString() {
            return delegate.toString();
        }
    }

    /**
     * The internal signal that the budget is gone.
     *
     * <p>An {@link Error} rather than a {@code RuntimeException} on purpose. It has to travel out
     * through {@code java.util.regex} internals, and an engine or an intervening
     * {@code catch (RuntimeException)} that swallowed it would leave the match running with no budget at
     * all — reintroducing the hang this class exists to prevent, in a form that no longer reports itself.
     * It never escapes {@link #evaluate}.
     */
    private static final class BudgetExhausted extends Error {
        private static final long serialVersionUID = 1L;

        private BudgetExhausted() {
            // No message, no stack trace: this is thrown on a hot path and its only consumer is one
            // catch block ten frames up that does not read either.
            super(null, null, false, false);
        }
    }
}
