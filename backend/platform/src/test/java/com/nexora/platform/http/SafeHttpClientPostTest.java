package com.nexora.platform.http;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** {@code postJson} keeps the URL controls of the GET paths. Nothing here reaches the network. */
@DisplayName("SafeHttpClient JSON POST")
class SafeHttpClientPostTest {

    private final SafeHttpClient client =
            new SafeHttpClient(new SimpleMeterRegistry(), SafeHttpClient.Settings.defaults());

    @Test
    @DisplayName("plain http, a non-https scheme and credentials in the URL are refused before any request")
    void urlControlsApply() {
        assertThatThrownBy(() -> client.postJson("http://example.com/translate", Map.of(), "{}"))
                .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
        assertThatThrownBy(() -> client.postJson("file:///etc/passwd", Map.of(), "{}"))
                .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
        assertThatThrownBy(() -> client.postJson("https://user:pass@example.com/", Map.of(), "{}"))
                .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
    }

    @Test
    @DisplayName("a loopback or private address is refused, so an operator URL cannot reach the metadata service")
    void privateAddressesRefused() {
        assertThatThrownBy(() -> client.postJson("https://127.0.0.1/translate", Map.of(), "{}"))
                .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
        assertThatThrownBy(() -> client.postJson("https://169.254.169.254/latest", Map.of(), "{}"))
                .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
    }

    @Test
    @DisplayName("Accept-Encoding cannot be overridden")
    void acceptEncodingIsFixed() {
        assertThatThrownBy(() -> client.postJson("https://example.com/", Map.of("Accept-Encoding", "gzip"), "{}"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
