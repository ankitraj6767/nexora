package com.nexora.pages.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("PageContactRules: what a page may point a visitor at")
class PageContactRulesTest {

    @Nested
    @DisplayName("call-to-action link")
    class CtaUrl {

        @ParameterizedTest
        @ValueSource(strings = {
                "https://example.com",
                "https://shop.example.co.in/book?slot=7pm#top",
                "HTTPS://Example.com/Path",
                "  https://example.com/trimmed  "})
        @DisplayName("accepts absolute https URLs with a real host")
        void acceptsHttps(String url) {
            assertThat(PageContactRules.ctaUrl(url)).isPresent();
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "http://example.com",
                "javascript:alert(1)",
                "data:text/html,<script>alert(1)</script>",
                "file:///etc/passwd",
                "mailto:someone@example.com",
                "ftp://example.com/file",
                "//example.com/protocol-relative",
                "example.com",
                "https://",
                "https://localhost/admin",
                "https://intranet/",
                "https://bank.example@evil.example/",
                "https://exa mple.com",
                ""})
        @DisplayName("refuses everything else")
        void refusesTheRest(String url) {
            assertThat(PageContactRules.ctaUrl(url)).isEmpty();
        }

        @Test
        @DisplayName("refuses null and anything over the column length")
        void refusesNullAndOverLong() {
            assertThat(PageContactRules.ctaUrl(null)).isEmpty();
            assertThat(PageContactRules.ctaUrl("https://example.com/" + "a".repeat(PageContactRules.URL_MAX)))
                    .isEmpty();
        }

        @Test
        @DisplayName("returns the trimmed value")
        void trims() {
            assertThat(PageContactRules.ctaUrl("  https://example.com/x ")).contains("https://example.com/x");
        }
    }

    @Nested
    @DisplayName("website")
    class Website {

        @Test
        @DisplayName("allows plain http as well as https")
        void allowsHttp() {
            assertThat(PageContactRules.websiteUrl("http://example.com")).isPresent();
            assertThat(PageContactRules.websiteUrl("https://example.com")).isPresent();
        }

        @Test
        @DisplayName("still refuses other schemes and credential prefixes")
        void refusesOthers() {
            assertThat(PageContactRules.websiteUrl("javascript:void(0)")).isEmpty();
            assertThat(PageContactRules.websiteUrl("http://user:pass@example.com")).isEmpty();
        }
    }

    @Nested
    @DisplayName("email and phone")
    class Contact {

        @Test
        @DisplayName("email is shape-checked")
        void email() {
            assertThat(PageContactRules.isValidEmail("hello@example.com")).isTrue();
            assertThat(PageContactRules.isValidEmail("not-an-email")).isFalse();
            assertThat(PageContactRules.isValidEmail("a@b")).isFalse();
            assertThat(PageContactRules.isValidEmail("with space@example.com")).isFalse();
        }

        @Test
        @DisplayName("phone allows separators and a leading plus, and counts digits")
        void phone() {
            assertThat(PageContactRules.isValidPhone("+91 98765 43210")).isTrue();
            assertThat(PageContactRules.isValidPhone("(022) 2345-6789")).isTrue();
            assertThat(PageContactRules.isValidPhone("12345")).isFalse();
            assertThat(PageContactRules.isValidPhone("call me maybe")).isFalse();
            assertThat(PageContactRules.isValidPhone("+1 234 567 890 123 456")).isFalse();
        }
    }
}
