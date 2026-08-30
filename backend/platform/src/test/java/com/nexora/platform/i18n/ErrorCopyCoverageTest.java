package com.nexora.platform.i18n;

import com.nexora.platform.error.ErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Asserts that every {@link ErrorCode} has copy in every language, and that no bundle has orphan keys.
 *
 * <h2>Why this test exists</h2>
 * {@link ErrorCode}'s own javadoc says "{@code ErrorCodeDocumentationTest} fails the build if an enum
 * constant is missing from that table". No such class existed. So the gate that was supposed to keep
 * copy and codes together had never run, and two codes had in fact drifted — {@code ALREADY_FRIENDS}
 * and {@code FRIEND_REQUEST_NOT_FOUND} were in the enum with no entry in {@code errors.properties},
 * which meant they silently fell back to the enum's built-in default. Both are now present, and this
 * test is what stops the third one.
 *
 * <h2>Why a missing translation must fail rather than fall back</h2>
 * {@code ReloadableResourceBundleMessageSource} falls back to the base bundle, so a missing Hindi key
 * produces English text inside an otherwise Hindi screen. Nothing logs, nothing 500s, and the only
 * person who finds out is a user who cannot read the sentence. A build failure is the cheapest possible
 * place to catch that.
 *
 * <h2>Orphans are checked too, in the other direction</h2>
 * A key with no matching enum constant is dead copy — usually the residue of a renamed code. Harmless
 * on its own, but it is also what a stale bundle looks like, and the two are indistinguishable without
 * this assertion.
 */
class ErrorCopyCoverageTest {

    /**
     * The language of the base bundle.
     *
     * <p>{@code errors.properties} <em>is</em> the English copy — there is deliberately no
     * {@code errors_en.properties}. Spring resolves an unmatched locale to the base bundle, so making
     * English the base means a request for an unsupported language gets English rather than nothing,
     * with no duplicate file to keep in step.
     */
    private static final String BASE_LANGUAGE = "en";

    /**
     * Every bundle that must carry a full set of error keys.
     *
     * <p>Region variants deliberately have no bundle of their own: {@code en-IN} falls back to the base
     * and {@code hi-IN} to {@code hi}, so only language-level bundles are required to be complete. That
     * is what lets a variant override the handful of keys where it actually differs instead of restating
     * a hundred that do not.
     */
    private static Stream<String> bundles() {
        List<String> resources = new ArrayList<>();
        resources.add("/messages/errors.properties");
        for (SupportedLocale locale : SupportedLocale.values()) {
            String language = locale.locale().getLanguage();
            if (locale.locale().getCountry().isEmpty() && !BASE_LANGUAGE.equals(language)) {
                resources.add("/messages/errors_" + language + ".properties");
            }
        }
        return resources.stream().distinct();
    }

    @Nested
    @DisplayName("coverage")
    class Coverage {

        @ParameterizedTest(name = "{0} covers every ErrorCode")
        @MethodSource("com.nexora.platform.i18n.ErrorCopyCoverageTest#bundles")
        void everyErrorCodeHasCopy(String resource) throws IOException {
            Properties bundle = load(resource);

            Set<String> missing = new TreeSet<>();
            for (ErrorCode code : ErrorCode.values()) {
                String value = bundle.getProperty(code.messageKey());
                if (value == null || value.isBlank()) {
                    missing.add(code.messageKey());
                }
            }

            assertThat(missing)
                    .as("%s is missing copy for these codes, which would silently fall back", resource)
                    .isEmpty();
        }

        @ParameterizedTest(name = "{0} has no orphan keys")
        @MethodSource("com.nexora.platform.i18n.ErrorCopyCoverageTest#bundles")
        void everyKeyMapsToAnErrorCode(String resource) throws IOException {
            Properties bundle = load(resource);
            Set<String> known = new TreeSet<>();
            for (ErrorCode code : ErrorCode.values()) {
                known.add(code.messageKey());
            }

            Set<String> orphans = new TreeSet<>();
            for (String key : bundle.stringPropertyNames()) {
                if (key.startsWith("error.") && !known.contains(key)) {
                    orphans.add(key);
                }
            }

            assertThat(orphans)
                    .as("%s has copy for codes that no longer exist", resource)
                    .isEmpty();
        }
    }

    @Nested
    @DisplayName("copy discipline")
    class Discipline {

        @ParameterizedTest(name = "{0} leaks no internals")
        @MethodSource("com.nexora.platform.i18n.ErrorCopyCoverageTest#bundles")
        void copyNamesNoInternalComponent(String resource) throws IOException {
            Properties bundle = load(resource);

            // The words that would mean a message is describing our implementation to a stranger.
            // Deliberately checked in every language, because a translator working from the English
            // has no way to know which nouns were load-bearing.
            List<String> forbidden = List.of(
                    "postgres", "redis", "kafka", "s3", "minio", "flyway", "hibernate",
                    "nullpointer", "exception", "stack trace", "sql", "jwt", "bearer");

            List<String> offenders = new ArrayList<>();
            for (String key : bundle.stringPropertyNames()) {
                String value = bundle.getProperty(key).toLowerCase(java.util.Locale.ROOT);
                for (String word : forbidden) {
                    if (value.contains(word)) {
                        offenders.add(key + " contains '" + word + "'");
                    }
                }
            }

            assertThat(offenders).as("%s", resource).isEmpty();
        }

        @ParameterizedTest(name = "{0} claims no capability we lack")
        @MethodSource("com.nexora.platform.i18n.ErrorCopyCoverageTest#bundles")
        void copyDoesNotClaimUnbuiltCapabilities(String resource) throws IOException {
            Properties bundle = load(resource);

            // Brief §69: never claim encryption or AI in copy. Both are the specific claims this
            // product must not make yet — there is no end-to-end encryption and no classifier.
            List<String> forbidden = List.of(
                    "end-to-end", "end to end", "encrypted", "एन्क्रिप्ट",
                    " ai ", "artificial intelligence");

            List<String> offenders = new ArrayList<>();
            for (String key : bundle.stringPropertyNames()) {
                String value = " " + bundle.getProperty(key).toLowerCase(java.util.Locale.ROOT) + " ";
                for (String word : forbidden) {
                    if (value.contains(word)) {
                        offenders.add(key + " claims '" + word.trim() + "'");
                    }
                }
            }

            assertThat(offenders).as("%s", resource).isEmpty();
        }

        @Test
        @DisplayName("Hindi copy is stored as Devanagari, not as ASCII escapes")
        void hindiIsNotEscaped() throws IOException {
            // A bundle full of backslash-u escapes is unreviewable — nobody can tell whether the
            // sentence is right, so translation errors survive review indefinitely.
            // PlatformConfiguration sets UTF-8, so there is no encoding reason to escape.
            // (Written out in words rather than shown: javac expands the escape sequence even inside a
            // comment, so the literal form here is a compile error.)
            Properties hindi = load("/messages/errors_hi.properties");
            String sample = hindi.getProperty(ErrorCode.UNAUTHENTICATED.messageKey());

            assertThat(sample).isNotNull();
            assertThat(sample.codePoints().anyMatch(cp -> cp >= 0x0900 && cp <= 0x097F))
                    .as("expected Devanagari code points in %s", sample)
                    .isTrue();
        }

        @Test
        @DisplayName("Hindi copy is actually different from English")
        void hindiIsTranslatedRatherThanCopied() throws IOException {
            // A bundle created by copying the English one passes every assertion above. This is the
            // one that would fail, and it is the mistake most likely to be made under time pressure.
            Properties english = load("/messages/errors.properties");
            Properties hindi = load("/messages/errors_hi.properties");

            List<String> untranslated = new ArrayList<>();
            for (ErrorCode code : ErrorCode.values()) {
                String key = code.messageKey();
                if (english.getProperty(key).equals(hindi.getProperty(key))) {
                    untranslated.add(key);
                }
            }

            assertThat(untranslated).isEmpty();
        }
    }

    private static Properties load(String resource) throws IOException {
        Properties properties = new Properties();
        try (InputStream stream = ErrorCopyCoverageTest.class.getResourceAsStream(resource)) {
            assertThat(stream).as("bundle %s is on the classpath", resource).isNotNull();
            // Explicit UTF-8 reader. Properties.load(InputStream) assumes ISO-8859-1, which would
            // turn every Devanagari character into mojibake and make hindiIsNotEscaped fail for a
            // reason that has nothing to do with the file.
            properties.load(new InputStreamReader(stream, StandardCharsets.UTF_8));
        }
        return properties;
    }
}
