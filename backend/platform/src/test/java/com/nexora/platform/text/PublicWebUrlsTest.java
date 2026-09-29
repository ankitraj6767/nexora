package com.nexora.platform.text;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("PublicWebUrls: a link a person may show other people")
class PublicWebUrlsTest {

    @Test
    @DisplayName("accepts absolute http and https with a dotted host, trimmed and otherwise unchanged")
    void accepts() {
        assertThat(PublicWebUrls.httpOrHttps("  https://Example.com/a?b=c#d ")).contains("https://Example.com/a?b=c#d");
        assertThat(PublicWebUrls.httpOrHttps("http://shop.example.in")).contains("http://shop.example.in");
        assertThat(PublicWebUrls.httpsOnly("https://book.example.com")).contains("https://book.example.com");
    }

    @Test
    @DisplayName("httpsOnly refuses plain http")
    void httpsOnly() {
        assertThat(PublicWebUrls.httpsOnly("http://book.example.com")).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "", "   ", "example.com", "//example.com", "javascript:alert(1)", "data:text/html,x",
            "file:///etc/passwd", "ftp://example.com", "https://localhost", "https://intranet/",
            "https://user:pass@example.com", "https://bank.example@evil.example/", "https://exa mple.com",
            "https://example.com/\tx", "mailto:a@example.com"})
    @DisplayName("refuses what is not a public web page")
    void refuses(String raw) {
        assertThat(PublicWebUrls.httpOrHttps(raw)).isEmpty();
    }

    @Test
    @DisplayName("refuses null and anything over 500 characters")
    void bounds() {
        assertThat(PublicWebUrls.httpOrHttps(null)).isEmpty();
        String atLimit = "https://example.com/" + "a".repeat(PublicWebUrls.MAX_LENGTH - 20);
        assertThat(PublicWebUrls.httpOrHttps(atLimit)).isPresent();
        assertThat(PublicWebUrls.httpOrHttps(atLimit + "a")).isEmpty();
    }
}
