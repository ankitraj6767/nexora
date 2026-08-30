package com.nexora.platform.http;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.time.Duration;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link SafeHttpClient}'s refusals.
 *
 * <h2>Scope, and why there is no happy path here</h2>
 * Everything asserted below is refused <em>before</em> a socket is opened, which is exactly why it can
 * be a unit test: no stub server, no network, no flake. The successful-fetch and redirect-following paths
 * need a real listener and belong in an integration test — and note that a "success" test of an SSRF
 * guard proves the least interesting half of it.
 *
 * <p>The literals used are loopback and metadata addresses rather than hostnames, so no DNS lookup is
 * involved and the refusal is attributable to the control under test rather than to a resolver.
 */
class SafeHttpClientTest {

    private MeterRegistry meters;
    private SafeHttpClient client;

    @BeforeEach
    void setUp() {
        meters = new SimpleMeterRegistry();
        client = new SafeHttpClient(meters, SafeHttpClient.Settings.defaults());
    }

    private static String reasonOf(Throwable t) {
        return ((SafeHttpClient.BlockedRequestException) t).reason();
    }

    @Nested
    @DisplayName("scheme")
    class Schemes {

        @ParameterizedTest
        @ValueSource(strings = {
                "file:///etc/passwd",
                "ftp://example.com/x",
                "gopher://example.com/x",
                "jar:file:///x!/y",
                "data:text/plain,hello",
                "ldap://example.com",
        })
        void nonHttpSchemesAreRefused(String url) {
            // file: is the cheapest SSRF there is, and gopher: is the classic way to reach a
            // line-oriented protocol like Redis or SMTP through a URL fetcher.
            assertThatThrownBy(() -> client.getText(url))
                    .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
        }

        @Test
        void plainHttpIsRefusedByDefault() {
            assertThatThrownBy(() -> client.getText("http://example.com/"))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("scheme"));
        }

        @Test
        void plainHttpIsAllowedOnlyWhenExplicitlyEnabled() {
            SafeHttpClient permissive =
                    new SafeHttpClient(meters, SafeHttpClient.Settings.allowingPlainHttp());
            // Still refused, but now for the address rather than the scheme — which is the assertion
            // that proves the scheme gate was the thing that changed and nothing else was loosened.
            assertThatThrownBy(() -> permissive.getText("http://127.0.0.1/"))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("blocked-address"));
        }
    }

    @Nested
    @DisplayName("authority")
    class Authority {

        @Test
        @DisplayName("credentials in the URL are refused")
        void userInfoIsRefused() {
            // The userinfo would be sent to whatever the host resolves to, and '@' in an authority is a
            // standard way to make a URL appear to point somewhere it does not.
            assertThatThrownBy(() -> client.getText("https://user:secret@example.com/"))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("userinfo"));
        }

        @Test
        @DisplayName("the refusal for credentials does not echo the password")
        void userInfoRefusalDoesNotLeakTheSecret() {
            assertThatThrownBy(() -> client.getText("https://user:hunter2@example.com/"))
                    .hasMessageNotContaining("hunter2");
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "https://127.0.0.1/",
                "https://127.0.0.1:443/x",
                "https://[::1]/",
                "https://169.254.169.254/latest/meta-data/",
                "https://10.0.0.5/",
                "https://192.168.1.1/",
                "https://[::ffff:127.0.0.1]/",
        })
        void blockedAddressesAreRefused(String url) {
            assertThatThrownBy(() -> client.getText(url))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("blocked-address"));
        }

        @Test
        @DisplayName("the metadata refusal says which range it hit")
        void refusalIsDiagnosable() {
            assertThatThrownBy(() -> client.getText("https://169.254.169.254/"))
                    .hasMessageContaining("metadata");
        }
    }

    @Nested
    @DisplayName("port")
    class Ports {

        @ParameterizedTest
        @ValueSource(strings = {
                "https://example.com:22/",
                "https://example.com:6379/",
                "https://example.com:5432/",
                "https://example.com:11211/",
                "https://example.com:25/",
        })
        void portsOutsideTheAllowListAreRefused(String url) {
            // A public IP on 6379 is somebody's Redis. The port gate is checked before resolution, so
            // these refusals need no DNS.
            assertThatThrownBy(() -> client.getText(url))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("port"));
        }

        @Test
        void anExplicitlyAllowedPortPassesThePortGate() {
            SafeHttpClient onOddPort = new SafeHttpClient(meters,
                    new SafeHttpClient.Settings(false, Set.of(8443), Duration.ofSeconds(1)));
            // 443 is now NOT allowed, so this proves the allow-list is consulted rather than augmented.
            assertThatThrownBy(() -> onOddPort.getText("https://127.0.0.1:443/"))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("port"));
        }
    }

    @Nested
    @DisplayName("malformed input")
    class Malformed {

        @ParameterizedTest
        @ValueSource(strings = {"", "   ", "not a url", "//example.com/x", "/relative", "mailto:a@b.c"})
        void unusableUrlsAreRefused(String url) {
            assertThatThrownBy(() -> client.getText(url))
                    .isInstanceOf(SafeHttpClient.BlockedRequestException.class);
        }

        @Test
        void nullIsRefused() {
            assertThatThrownBy(() -> client.getText(null))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("empty url"));
        }

        @Test
        void anAbsurdlyLongUrlIsRefusedBeforeParsing() {
            String url = "https://example.com/" + "a".repeat(4096);
            assertThatThrownBy(() -> client.getText(url))
                    .isInstanceOfSatisfying(SafeHttpClient.BlockedRequestException.class,
                            e -> assertThat(e.reason()).isEqualTo("url too long"));
        }
    }

    @Nested
    @DisplayName("telemetry and configuration")
    class Observability {

        @Test
        void everyRefusalIsCounted() {
            // An operator needs to see refusals: a spike is either an attack or a broken integration,
            // and both need to be visible without reading logs.
            try {
                client.getText("https://169.254.169.254/");
            } catch (Exception expected) {
                // asserted below
            }
            double refusals = meters.find("nexora_outbound_fetch_total").counters().stream()
                    .mapToDouble(io.micrometer.core.instrument.Counter::count)
                    .sum();
            assertThat(refusals).isEqualTo(1.0d);
        }

        @Test
        void settingsAreReportableForAStartupLog() {
            assertThat(client.describeSettings())
                    .anySatisfy(line -> assertThat(line).contains("schemes=https"))
                    .anySatisfy(line -> assertThat(line).contains("maxRedirects=3"));
        }

        @Test
        void emptyPortAllowListIsRejectedAtConstruction() {
            // A settings object that allows nothing would refuse every fetch at runtime with a port
            // error, which reads as a data problem rather than a misconfiguration.
            assertThatThrownBy(() ->
                    new SafeHttpClient.Settings(false, Set.of(), Duration.ofSeconds(1)))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() ->
                    new SafeHttpClient.Settings(false, Set.of(443), Duration.ZERO))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }
}
