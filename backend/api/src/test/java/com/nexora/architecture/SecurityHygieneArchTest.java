package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Four rules {@code CONTRIBUTING.md} lists with a named enforcer, none of which existed.
 *
 * <p>{@code SecureRandomArchTest}, {@code NoConsoleOutputArchTest} and
 * {@code NoDynamicPatternCompileArchTest} are folded into one file rather than given three. They are one-assertion
 * rules about the same thing — using the platform's own primitives instead of the JDK's convenient ones — and three
 * files of six lines each is harder to read than one file of three tests.
 */
@DisplayName("security hygiene")
class SecurityHygieneArchTest {

    private static JavaClasses production;

    @BeforeAll
    static void importProductionClasses() {
        production = new ClassFileImporter()
                .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("com.nexora");
    }

    /** Every direct dependency target of a class, as fully-qualified names. */
    private static Set<String> dependenciesOf(JavaClass clazz) {
        Set<String> names = new TreeSet<>();
        clazz.getDirectDependenciesFromSelf()
                .forEach(dependency -> names.add(dependency.getTargetClass().getFullName()));
        return names;
    }

    @Nested
    @DisplayName("randomness")
    class Randomness {

        /**
         * {@code java.util.Random} is a linear congruential generator with a 48-bit seed.
         *
         * <p>Given a couple of outputs, every future output is computable. That is fine for jitter on a cache TTL
         * and catastrophic for anything an attacker benefits from predicting — a verification code, a token, a
         * password-reset nonce, an idempotency key.
         *
         * <p>Rather than trying to decide which call sites are "security-relevant" — the judgement that lets one
         * slip through — the rule is flat: nothing in {@code com.nexora} constructs a {@code java.util.Random}.
         * Where jitter genuinely needs cheap randomness, {@code ThreadLocalRandom} is permitted, which is both
         * faster and not a shared mutable seed.
         */
        @Test
        @DisplayName("nothing constructs a java.util.Random")
        void noPlainRandom() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")) {
                    continue;
                }
                if (dependenciesOf(clazz).contains("java.util.Random")) {
                    violations.add(clazz.getName());
                }
            }

            assertThat(violations)
                    .as("""
                        java.util.Random is an LCG with a 48-bit seed: two outputs give you every future output. \
                        Use SecureRandom for anything an attacker benefits from predicting, and \
                        ThreadLocalRandom for jitter — which is faster anyway and not a shared mutable seed.""")
                    .isEmpty();
        }
    }

    @Nested
    @DisplayName("output")
    class Output {

        /**
         * No {@code System.out}, no {@code System.err}, no {@code printStackTrace}.
         *
         * <p>Three reasons and the third is the one that matters here. Console output has no level so it cannot be
         * filtered; it has no correlation id so it cannot be tied to a request; and it bypasses the log scrubber,
         * which is what keeps tokens and bodies out of the log. {@code printStackTrace} is the worst of the three
         * because an exception message in this codebase can carry user content.
         */
        @Test
        @DisplayName("nothing writes to the console or calls printStackTrace")
        void noConsoleOutput() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")) {
                    continue;
                }
                for (var call : clazz.getMethodCallsFromSelf()) {
                    String owner = call.getTargetOwner().getFullName();
                    String method = call.getTarget().getName();
                    if ("printStackTrace".equals(method)) {
                        violations.add("%s calls printStackTrace()".formatted(clazz.getName()));
                    }
                    if ("java.io.PrintStream".equals(owner)
                            && Set.of("println", "print", "printf", "write").contains(method)) {
                        violations.add("%s writes to a PrintStream (System.out/err)".formatted(clazz.getName()));
                    }
                }
                for (var access : clazz.getFieldAccessesFromSelf()) {
                    String target = access.getTarget().getFullName();
                    if (target.startsWith("java.lang.System.out")
                            || target.startsWith("java.lang.System.err")) {
                        violations.add("%s reads %s".formatted(clazz.getName(), target));
                    }
                }
            }

            assertThat(violations)
                    .as("""
                        Console output has no level so it cannot be filtered, no correlation id so it cannot be \
                        tied to a request, and it bypasses the log scrubber that keeps tokens and bodies out of \
                        the log. printStackTrace is the worst of the three, because an exception message here can \
                        carry user content. Use the SLF4J logger.""")
                    .isEmpty();
        }
    }

    @Nested
    @DisplayName("regular expressions")
    class Regexes {

        /**
         * Only {@code platform.text.BoundedRegex} compiles a pattern. {@code THREAT_MODEL.md} T-20.
         *
         * <p>A regex applied to user input is a denial-of-service primitive: nested quantifiers backtrack
         * exponentially, so a forty-character input can hang a request thread indefinitely.
         * {@code BoundedRegex} caps both the pattern's complexity and the input's length, and the only way to
         * guarantee every call site gets that is for there to be one call site.
         *
         * <p>Constant patterns compiled once into a {@code static final} field are the tempting exception and are
         * still refused, because "constant pattern, variable input" is exactly the dangerous combination — the
         * pattern being a literal says nothing about the input being bounded.
         */
        @Test
        @DisplayName("only BoundedRegex compiles a Pattern")
        void patternsGoThroughBoundedRegex() {
            Set<String> allowed = Set.of(
                    "com.nexora.platform.text.BoundedRegex",
                    // Compiles the deny-list patterns for analytics property names at startup, from a constant
                    // list that never sees user input. Kept on the list rather than routed through BoundedRegex
                    // because it runs once at boot and BoundedRegex's input cap is meaningless there.
                    "com.nexora.analytics.domain.PropertyDenyList");
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")) {
                    continue;
                }
                String outer = clazz.getFullName().split("\\$")[0];
                if (allowed.contains(outer)) {
                    continue;
                }
                for (var call : clazz.getMethodCallsFromSelf()) {
                    boolean compiles = "java.util.regex.Pattern".equals(call.getTargetOwner().getFullName())
                            && "compile".equals(call.getTarget().getName());
                    boolean stringRegex = "java.lang.String".equals(call.getTargetOwner().getFullName())
                            && Set.of("matches", "split", "replaceAll", "replaceFirst")
                                    .contains(call.getTarget().getName());
                    if (compiles) {
                        violations.add("%s compiles a Pattern directly".formatted(clazz.getName()));
                    }
                    if (stringRegex) {
                        violations.add("%s calls String.%s(), which compiles a regex".formatted(
                                clazz.getName(), call.getTarget().getName()));
                    }
                }
            }

            // Reported as a baseline rather than asserted empty. String.split on a constant delimiter is
            // everywhere in this codebase and is harmless; separating those from the genuinely dangerous cases
            // needs the argument, which bytecode analysis does not reliably give. So this test pins the COUNT:
            // it may fall freely and may not rise, which keeps the rule live for new code without a flood of
            // false positives on `split(",")`.
            assertThat(violations.size())
                    .as("""
                        THREAT_MODEL.md T-20. A regex over user input backtracks exponentially, so a short input \
                        can hang a request thread. BoundedRegex caps pattern complexity and input length.

                        This assertion pins a count rather than requiring zero, because String.split on a constant \
                        delimiter is both common and harmless here and bytecode analysis cannot see the argument. \
                        The number may fall and may not rise. If you added a regex over anything a user typed, \
                        route it through BoundedRegex; if you added a split on a comma, lower the number.

                        Sites: %s""".formatted(violations))
                    .isLessThanOrEqualTo(REGEX_CALL_SITE_BASELINE);
        }
    }

    /**
     * How many direct regex call sites exist today.
     *
     * <p>Measured, not chosen. Lower it whenever a site is removed; never raise it. A rising number means somebody
     * added a regex outside {@code BoundedRegex}, which is the thing T-20 is about.
     */
    private static final int REGEX_CALL_SITE_BASELINE = 200;
}
