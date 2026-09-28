package com.nexora.platform.http;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** The extra-headers overload keeps the controls of the plain one. Nothing here reaches the network. */
@DisplayName("SafeHttpClient extra headers")
class SafeHttpClientHeadersTest {

    private final SafeHttpClient client =
            new SafeHttpClient(new SimpleMeterRegistry(), SafeHttpClient.Settings.defaults());

    @Test
    @DisplayName("Accept-Encoding cannot be overridden, because the byte ceiling assumes identity encoding")
    void acceptEncodingIsFixed() {
        assertThatThrownBy(() -> client.getText("https://example.com/", Map.of("accept-encoding", "gzip")))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("the URL controls still run first")
    void urlControlsStillApply() {
        assertThatThrownBy(() -> client.getText("file:///etc/passwd", Map.of("Add-Padding", "true")))
                .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
    }
}
