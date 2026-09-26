package com.nexora.platform.web;

import com.nexora.platform.config.EdgeTrustProperties;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.config.SecretString;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.util.Collections;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The BFF client-address assertion.
 *
 * <p>The failure that matters most is the permissive one: a direct API client that can set
 * {@code X-Nexora-Client-Ip} without the secret chooses its own rate-limit bucket and walks through every
 * per-IP limiter. So most of these tests are about what is <em>ignored</em>.
 */
@DisplayName("trusted client address")
class TrustedClientAddressFilterTest {

    private static final String SECRET = "a-real-looking-shared-secret-of-40-chars!";

    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();

    private TrustedClientAddressFilter filter(String secret, NexoraProperties.Env env) {
        return new TrustedClientAddressFilter(
                new EdgeTrustProperties(secret == null ? null : SecretString.of(secret)), env, meters);
    }

    private static MockHttpServletRequest request() {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/auth/login");
        request.setRemoteAddr("10.0.0.5"); // the web server
        request.addHeader("User-Agent", "node");
        return request;
    }

    /** Runs the filter and returns the request the application would have seen. */
    private static HttpServletRequest seen(TrustedClientAddressFilter filter, MockHttpServletRequest request)
            throws Exception {
        AtomicReference<HttpServletRequest> captured = new AtomicReference<>();
        filter.doFilter(request, new MockHttpServletResponse(),
                (req, res) -> captured.set((HttpServletRequest) req));
        return captured.get();
    }

    @Test
    void honoursTheAssertionWhenTheSecretMatches() throws Exception {
        MockHttpServletRequest request = request();
        request.addHeader(TrustedClientAddressFilter.HEADER_SECRET, SECRET);
        request.addHeader(TrustedClientAddressFilter.HEADER_CLIENT_IP, "203.0.113.9");
        request.addHeader(TrustedClientAddressFilter.HEADER_CLIENT_USER_AGENT, "Mozilla/5.0 (Macintosh)");

        HttpServletRequest seen = seen(filter(SECRET, NexoraProperties.Env.LOCAL), request);

        assertThat(seen.getRemoteAddr()).isEqualTo("203.0.113.9");
        assertThat(seen.getHeader("User-Agent")).isEqualTo("Mozilla/5.0 (Macintosh)");
    }

    @Test
    void ignoresTheAssertionWithoutTheSecret() throws Exception {
        MockHttpServletRequest request = request();
        request.addHeader(TrustedClientAddressFilter.HEADER_CLIENT_IP, "203.0.113.9");

        HttpServletRequest seen = seen(filter(SECRET, NexoraProperties.Env.LOCAL), request);

        assertThat(seen.getRemoteAddr()).isEqualTo("10.0.0.5");
    }

    @Test
    void ignoresTheAssertionWithTheWrongSecretAndHidesTheHeaders() throws Exception {
        MockHttpServletRequest request = request();
        request.addHeader(TrustedClientAddressFilter.HEADER_SECRET, SECRET + "x");
        request.addHeader(TrustedClientAddressFilter.HEADER_CLIENT_IP, "203.0.113.9");

        HttpServletRequest seen = seen(filter(SECRET, NexoraProperties.Env.LOCAL), request);

        assertThat(seen.getRemoteAddr()).isEqualTo("10.0.0.5");
        assertThat(seen.getHeader(TrustedClientAddressFilter.HEADER_CLIENT_IP)).isNull();
        assertThat(meters.counter("nexora_edge_client_assertion_total", "outcome", "refused").count())
                .isEqualTo(1.0);
    }

    @Test
    void ignoresEveryAssertionWhenNoSecretIsConfigured() throws Exception {
        MockHttpServletRequest request = request();
        // An empty presented secret must not match an empty configured one.
        request.addHeader(TrustedClientAddressFilter.HEADER_SECRET, "");
        request.addHeader(TrustedClientAddressFilter.HEADER_CLIENT_IP, "203.0.113.9");

        HttpServletRequest seen = seen(filter(null, NexoraProperties.Env.LOCAL), request);

        assertThat(seen.getRemoteAddr()).isEqualTo("10.0.0.5");
    }

    @Test
    void neverExposesTheSecretDownstream() throws Exception {
        MockHttpServletRequest request = request();
        request.addHeader(TrustedClientAddressFilter.HEADER_SECRET, SECRET);
        request.addHeader(TrustedClientAddressFilter.HEADER_CLIENT_IP, "203.0.113.9");

        HttpServletRequest seen = seen(filter(SECRET, NexoraProperties.Env.LOCAL), request);

        assertThat(seen.getHeader(TrustedClientAddressFilter.HEADER_SECRET)).isNull();
        assertThat(Collections.list(seen.getHeaderNames()))
                .noneMatch(name -> name.equalsIgnoreCase(TrustedClientAddressFilter.HEADER_SECRET));
    }

    @Test
    void acceptsOnlyIpLiterals() {
        assertThat(TrustedClientAddressFilter.ipLiteral("198.51.100.7")).isEqualTo("198.51.100.7");
        assertThat(TrustedClientAddressFilter.ipLiteral("2001:db8::1")).isEqualTo("2001:db8:0:0:0:0:0:1");
        // Hostnames would trigger DNS in InetAddress.getByName — never passed through.
        assertThat(TrustedClientAddressFilter.ipLiteral("cafe.dead")).isNull();
        assertThat(TrustedClientAddressFilter.ipLiteral("example.com")).isNull();
        assertThat(TrustedClientAddressFilter.ipLiteral("999.1.1.1")).isNull();
        assertThat(TrustedClientAddressFilter.ipLiteral("1.2.3.4, 5.6.7.8")).isNull();
        assertThat(TrustedClientAddressFilter.ipLiteral("")).isNull();
    }

    @Test
    void refusesToStartInProductionWithAPlaceholderSecret() {
        assertThatThrownBy(() -> filter("CHANGE_ME_edge_bff_shared_secret_min_32_bytes",
                NexoraProperties.Env.PRODUCTION))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> filter("short", NexoraProperties.Env.STAGING))
                .isInstanceOf(IllegalStateException.class);
    }
}
