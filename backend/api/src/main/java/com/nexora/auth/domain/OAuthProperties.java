package com.nexora.auth.domain;

import com.nexora.platform.config.SecretString;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

/**
 * Google and Apple sign-in. Each provider is enabled exactly when its credentials are present; there is no
 * separate switch to disagree with them.
 *
 * @param redirectOrigins the web origins a provider may redirect back to. The redirect URI must be exactly
 *                        {@code <origin>/oauth/<provider>/callback} for one of these, so a caller cannot have
 *                        a code delivered anywhere else
 */
@ConfigurationProperties(prefix = "nexora.oauth")
public record OAuthProperties(List<String> redirectOrigins, Google google, Apple apple) {

    public OAuthProperties {
        redirectOrigins = clean(redirectOrigins);
        google = google == null ? new Google(null, null, null, null, null, null, null) : google;
        apple = apple == null ? new Apple(null, null, null, null, null, null, null, null, null) : apple;
    }

    static List<String> clean(List<String> values) {
        return values == null ? List.of()
                : values.stream().map(String::strip).filter(value -> !value.isEmpty()).toList();
    }

    /**
     * @param clientId        the web OAuth client id; also the audience of tokens the web flow receives
     * @param clientSecret    the web client's secret, for the code exchange. Kept in the secret store
     * @param nativeClientIds Android and iOS client ids, accepted as ID-token audiences from the apps
     */
    public record Google(String clientId, SecretString clientSecret, List<String> nativeClientIds,
                         String authorizationEndpoint, String tokenEndpoint, String jwksUri, String issuer) {

        public Google {
            nativeClientIds = clean(nativeClientIds);
        }

        public boolean configured() {
            return present(clientId) && clientSecret != null && !clientSecret.isEmpty();
        }

        public List<String> audiences() {
            return java.util.stream.Stream.concat(java.util.stream.Stream.of(clientId), nativeClientIds.stream())
                    .filter(OAuthProperties::present).toList();
        }

        public String authorizationUrl() {
            return or(authorizationEndpoint, "https://accounts.google.com/o/oauth2/v2/auth");
        }

        public String tokenUrl() {
            return or(tokenEndpoint, "https://oauth2.googleapis.com/token");
        }

        public String jwks() {
            return or(jwksUri, "https://www.googleapis.com/oauth2/v3/certs");
        }

        /** Google signs with either spelling of its issuer. */
        public List<String> issuers() {
            return present(issuer) ? List.of(issuer) : List.of("https://accounts.google.com", "accounts.google.com");
        }
    }

    /**
     * @param servicesId the Services ID used by the web flow (its client id)
     * @param bundleIds  iOS bundle ids, accepted as ID-token audiences from the app
     * @param teamId     Apple developer team id, the issuer of the client-secret JWT
     * @param keyId      the Sign in with Apple key id
     * @param privateKey the .p8 key contents (PEM or base64 of it), which signs the client secret
     */
    public record Apple(String servicesId, List<String> bundleIds, String teamId, String keyId,
                        SecretString privateKey, String authorizationEndpoint, String tokenEndpoint,
                        String jwksUri, String issuer) {

        public Apple {
            bundleIds = clean(bundleIds);
        }

        public boolean configured() {
            return present(servicesId) && present(teamId) && present(keyId)
                    && privateKey != null && !privateKey.isEmpty();
        }

        public List<String> audiences() {
            return java.util.stream.Stream.concat(java.util.stream.Stream.of(servicesId), bundleIds.stream())
                    .filter(OAuthProperties::present).toList();
        }

        public String authorizationUrl() {
            return or(authorizationEndpoint, "https://appleid.apple.com/auth/authorize");
        }

        public String tokenUrl() {
            return or(tokenEndpoint, "https://appleid.apple.com/auth/token");
        }

        public String jwks() {
            return or(jwksUri, "https://appleid.apple.com/auth/keys");
        }

        public String issuerValue() {
            return or(issuer, "https://appleid.apple.com");
        }
    }

    static boolean present(String value) {
        return value != null && !value.isBlank();
    }

    private static String or(String value, String fallback) {
        return present(value) ? value.strip() : fallback;
    }
}
