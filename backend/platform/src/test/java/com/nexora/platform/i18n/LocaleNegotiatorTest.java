package com.nexora.platform.i18n;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletRequest;

import java.util.Locale;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link LocaleNegotiator} — the ordering that the bean it replaced claimed but could not perform.
 *
 * <p>The load-bearing assertion is {@link Account#accountPreferenceBeatsTheHeader()}: the previous
 * implementation was an {@code AcceptHeaderLocaleResolver}, so that one case had always failed while the
 * javadoc said it passed.
 */
class LocaleNegotiatorTest {

    private final LocaleNegotiator negotiator = new LocaleNegotiator();

    @AfterEach
    void clearPrincipal() {
        // CurrentPrincipal is thread-local. Leaking one into the next test would make results depend on
        // execution order, which is the hardest kind of test failure to read.
        CurrentPrincipal.clear();
    }

    private static MockHttpServletRequest requestWith(String acceptLanguage) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        if (acceptLanguage != null) {
            request.addHeader("Accept-Language", acceptLanguage);
        }
        return request;
    }

    private static void signedInWithLocale(String locale) {
        CurrentPrincipal.set(new NexoraPrincipal(
                UUID.randomUUID(),
                UUID.randomUUID(),
                Set.of(Role.USER),
                Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),
                null,
                null,
                locale, null));
    }

    @Nested
    @DisplayName("the account preference")
    class Account {

        @Test
        @DisplayName("beats Accept-Language, which is the whole reason this class exists")
        void accountPreferenceBeatsTheHeader() {
            signedInWithLocale("hi-IN");

            // A borrowed phone configured in English. The person set Hindi, so they get Hindi.
            assertThat(negotiator.resolveLocale(requestWith("en-GB,en;q=0.9")))
                    .isEqualTo(Locale.forLanguageTag("hi-IN"));
        }

        @Test
        void isUsedWhenThereIsNoHeaderAtAll() {
            signedInWithLocale("hi");
            assertThat(negotiator.resolveLocale(requestWith(null)))
                    .isEqualTo(Locale.forLanguageTag("hi"));
        }

        @ParameterizedTest
        @ValueSource(strings = {"fr", "xx-YY", "", " "})
        void anUnsupportedStoredValueFallsThroughToTheHeader(String stored) {
            // A locale column written by a future release, or corrupted. Falling through is right:
            // the header is still a real signal, and refusing the request would be absurd.
            signedInWithLocale(stored);
            assertThat(negotiator.resolveLocale(requestWith("hi")))
                    .isEqualTo(Locale.forLanguageTag("hi"));
        }

        @Test
        void aNullStoredValueFallsThroughToTheHeader() {
            signedInWithLocale(null);
            assertThat(negotiator.resolveLocale(requestWith("hi")))
                    .isEqualTo(Locale.forLanguageTag("hi"));
        }

        @Test
        @DisplayName("the anonymous principal is not treated as a preference for the default")
        void anonymousDefersToTheHeader() {
            CurrentPrincipal.set(NexoraPrincipal.anonymous());
            assertThat(negotiator.resolveLocale(requestWith("hi")))
                    .isEqualTo(Locale.forLanguageTag("hi"));
        }
    }

    @Nested
    @DisplayName("Accept-Language")
    class AcceptLanguage {

        @ParameterizedTest
        @CsvSource({
                "hi, hi",
                "hi-IN, hi-IN",
                "en, en",
                "en-IN, en-IN",
                "'hi,en', hi",
                "'hi;q=0.9,en;q=0.8', hi",
                // en-GB is supported via language fallback, so it wins as the first entry. Listed with
                // this expectation on purpose: it reads like it should be Hindi, and it should not be —
                // the client said British English first and Hindi only as a lower-ranked alternative.
                "'en-GB,hi;q=0.7', en",
                // An unsupported first entry is skipped rather than ending the search.
                "'fr-FR,hi;q=0.7', hi",
        })
        void picksTheFirstSupportedEntry(String header, String expected) {
            assertThat(negotiator.resolveLocale(requestWith(header)))
                    .isEqualTo(Locale.forLanguageTag(expected));
        }

        @Test
        @DisplayName("q=0 means 'not this one' and is skipped")
        void explicitRefusalIsHonoured() {
            // RFC 9110: q=0 is a refusal, not a weak preference. Honouring it is what distinguishes
            // reading the header from pattern-matching it.
            assertThat(negotiator.resolveLocale(requestWith("hi;q=0,en")))
                    .isEqualTo(Locale.forLanguageTag("en"));
        }

        @Test
        void aWildcardIsNotAPreference() {
            // "*" means "anything", so it must not win over the product default.
            assertThat(negotiator.resolveLocale(requestWith("*")))
                    .isEqualTo(SupportedLocale.DEFAULT.locale());
        }

        @ParameterizedTest
        @ValueSource(strings = {"fr", "de,fr;q=0.8", "zh-CN", "", "   ", ";;;", "q=0.9"})
        void unsupportedOrMalformedHeadersFallToTheDefault(String header) {
            assertThat(negotiator.resolveLocale(requestWith(header)))
                    .isEqualTo(SupportedLocale.DEFAULT.locale());
        }

        @Test
        void aMalformedQualityDoesNotDiscardAnOtherwiseGoodEntry() {
            assertThat(negotiator.resolveLocale(requestWith("hi;q=banana")))
                    .isEqualTo(Locale.forLanguageTag("hi"));
        }

        @Test
        @DisplayName("an absurdly long header is abandoned rather than parsed")
        void theHeaderIsBounded() {
            // Attacker-controlled and unbounded. The cap means the work is constant regardless of what
            // is sent; the result is the default, which is a correct answer for a nonsense header.
            String flood = "fr,".repeat(5000) + "hi";
            assertThat(negotiator.resolveLocale(requestWith(flood)))
                    .isEqualTo(SupportedLocale.DEFAULT.locale());
        }

        @Test
        void aSupportedEntryWithinTheCapIsStillFound() {
            String header = "fr,".repeat(5) + "hi";
            assertThat(negotiator.resolveLocale(requestWith(header)))
                    .isEqualTo(Locale.forLanguageTag("hi"));
        }
    }

    @Nested
    @DisplayName("immutability")
    class Immutability {

        @Test
        @DisplayName("setLocale is refused, so a request cannot change a stored preference")
        void setLocaleThrows() {
            // A writable resolver would be a second, undocumented way to mutate a user preference —
            // reachable from a GET, with no authorization declaration anywhere near it.
            assertThatThrownBy(() ->
                    negotiator.setLocale(requestWith("hi"), null, Locale.forLanguageTag("hi")))
                    .isInstanceOf(UnsupportedOperationException.class)
                    .hasMessageContaining("account settings");
        }
    }
}
