package com.nexora.auth.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.net.http.HttpClient;
import java.time.Clock;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Unconfigured Google and Apple sign-in stay absent: capabilities report false, and every
 * provider call answers {@code 501} rather than attempting a round trip with empty credentials.
 */
@DisplayName("OAuth providers when unconfigured")
class OAuthUnconfiguredTest {

    private final OAuthProviders providers = new OAuthProviders(
            new OAuthProperties(List.of("http://localhost:3100"), null, null),
            HttpClient.newHttpClient(),
            Clock.systemUTC());

    @Test
    void neitherProviderAdvertisesItself() {
        assertThat(providers.googleSignIn()).isFalse();
        assertThat(providers.appleSignIn()).isFalse();
        assertThat(providers.configuredProviders()).isEmpty();
    }

    @Test
    void everyCeremonyAnswersNotImplemented() {
        assertThatThrownBy(() -> providers.authorizationUrl(OAuthProvider.GOOGLE,
                "http://localhost:3100/oauth/google/callback", "s", "n", "c"))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_IMPLEMENTED));
        assertThatThrownBy(() -> providers.verify(OAuthProvider.APPLE, "not-a-token"))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_IMPLEMENTED));
    }
}
