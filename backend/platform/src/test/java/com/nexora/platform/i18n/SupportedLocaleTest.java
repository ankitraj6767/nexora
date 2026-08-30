package com.nexora.platform.i18n;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;

/** {@link SupportedLocale} — the catalogue that ties a supported language to copy that exists. */
class SupportedLocaleTest {

    @Nested
    @DisplayName("parsing")
    class Parsing {

        @ParameterizedTest
        @EnumSource(SupportedLocale.class)
        void everyConstantParsesFromItsOwnTag(SupportedLocale locale) {
            assertThat(SupportedLocale.parse(locale.tag())).contains(locale);
        }

        @ParameterizedTest
        @CsvSource({
                "en, ENGLISH",
                "EN, ENGLISH",
                "en-IN, ENGLISH_INDIA",
                "en_IN, ENGLISH_INDIA",
                "EN-in, ENGLISH_INDIA",
                "hi, HINDI",
                "hi-IN, HINDI_INDIA",
                "hi_in, HINDI_INDIA",
        })
        void toleratesCaseAndUnderscoreForms(String input, SupportedLocale expected) {
            // Underscores because a locale round-tripped through a Java Locale.toString() is "hi_IN",
            // and that value can reach us from an older client or a database column.
            assertThat(SupportedLocale.parse(input)).contains(expected);
        }

        @Test
        @DisplayName("the exact tag wins over the language subtag")
        void exactMatchTakesPrecedence() {
            // If the language pass ran first, "en-IN" would be captured by ENGLISH — which is the same
            // language but the wrong conventions, and the bug would be invisible in tests that only
            // check the language.
            assertThat(SupportedLocale.parse("en-IN")).contains(SupportedLocale.ENGLISH_INDIA);
            assertThat(SupportedLocale.parse("hi-IN")).contains(SupportedLocale.HINDI_INDIA);
        }

        @Test
        @DisplayName("an unknown region falls back to the language rather than to the default")
        void unknownRegionFallsBackToLanguage() {
            // A real header value: Hindi as written by a US-configured browser. Falling all the way to
            // en-IN would serve English to somebody who asked for Hindi twice over.
            assertThat(SupportedLocale.parse("hi-US")).contains(SupportedLocale.HINDI);
            assertThat(SupportedLocale.parse("en-GB")).contains(SupportedLocale.ENGLISH);
        }

        @Test
        void aScriptSubtagStillResolvesToItsLanguage() {
            assertThat(SupportedLocale.parse("hi-Latn-IN")).contains(SupportedLocale.HINDI);
        }

        @ParameterizedTest
        @ValueSource(strings = {"fr", "de", "zh-CN", "xx", "!!", "123", "-", "q=0.9"})
        void unsupportedValuesReturnEmptyRatherThanThrowing(String input) {
            // These arrive from clients and from old database rows. An exception here would turn a
            // cosmetic preference into a 500 on every request the account makes.
            assertThat(SupportedLocale.parse(input)).isEmpty();
        }

        @Test
        @DisplayName("a trailing hyphen still resolves, because the language subtag is intact")
        void aTrailingHyphenIsTolerated() {
            // "en-" is malformed but unambiguous about the language, and Locale.forLanguageTag reads it
            // as "en". Refusing it would serve the default to somebody who told us what they wanted;
            // this is asserted rather than left implicit because it looks like a value that should fail.
            assertThat(SupportedLocale.parse("en-")).contains(SupportedLocale.ENGLISH);
        }

        @ParameterizedTest
        @ValueSource(strings = {"", " ", "\t"})
        void blankIsEmpty(String input) {
            assertThat(SupportedLocale.parse(input)).isEmpty();
        }

        @Test
        void nullIsEmpty() {
            // The anonymous principal carries a null locale, so this is the common path and not an edge.
            assertThat(SupportedLocale.parse(null)).isEmpty();
        }
    }

    @Nested
    @DisplayName("the catalogue")
    class Catalogue {

        @Test
        void theDefaultIsIndianEnglishAndNotTheJvmDefault() {
            assertThat(SupportedLocale.DEFAULT).isEqualTo(SupportedLocale.ENGLISH_INDIA);
            assertThat(SupportedLocale.DEFAULT.tag()).isEqualTo("en-IN");
        }

        @Test
        void everyConstantProducesAUsableLocale() {
            for (SupportedLocale locale : SupportedLocale.values()) {
                assertThat(locale.locale().getLanguage()).isNotBlank();
                assertThat(locale.locale().toLanguageTag()).isEqualTo(locale.tag());
            }
        }

        @Test
        void localesAreExposedInDeclarationOrder() {
            assertThat(SupportedLocale.locales())
                    .containsExactly(
                            SupportedLocale.ENGLISH.locale(),
                            SupportedLocale.ENGLISH_INDIA.locale(),
                            SupportedLocale.HINDI.locale(),
                            SupportedLocale.HINDI_INDIA.locale());
        }

        @Test
        @DisplayName("every language has a base constant, so bundle fallback always terminates")
        void everyRegionVariantHasABaseLanguage() {
            // hi-IN falls back to hi, which must exist as a constant or the bundle it needs is one
            // nobody was required to write.
            for (SupportedLocale locale : SupportedLocale.values()) {
                if (!locale.locale().getCountry().isEmpty()) {
                    assertThat(SupportedLocale.parse(locale.locale().getLanguage()))
                            .as("%s has no base-language constant", locale)
                            .isPresent();
                }
            }
        }

        @Test
        void isSupportedAgreesWithParse() {
            assertThat(SupportedLocale.isSupported("hi")).isTrue();
            assertThat(SupportedLocale.isSupported("fr")).isFalse();
            assertThat(SupportedLocale.isSupported(null)).isFalse();
        }
    }
}
