package com.nexora.platform.outbound;

import com.nexora.platform.config.SecretString;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Push provider credentials. A provider is enabled exactly when its credentials are present — there is no
 * separate "enabled" switch to disagree with them — unless {@code nexora.providers.push=noop} turns push off.
 *
 * @param fcm  Firebase Cloud Messaging (Android, and iOS apps that route through Firebase)
 * @param apns Apple Push Notification service, token-based (.p8) authentication
 */
@ConfigurationProperties(prefix = "nexora.push")
public record PushProperties(Fcm fcm, Apns apns) {

    public PushProperties {
        fcm = fcm == null ? new Fcm(null, null, null, null) : fcm;
        apns = apns == null ? new Apns(null, null, null, null, false, null) : apns;
    }

    /**
     * @param projectId          the Firebase project id
     * @param serviceAccountJson the service-account key JSON (raw or base64). Needs only the
     *                           {@code cloudmessaging} scope; grant nothing else to that account
     * @param endpoint           override for tests; defaults to {@code https://fcm.googleapis.com}
     * @param tokenEndpoint      override for tests; defaults to the account's {@code token_uri}
     */
    public record Fcm(String projectId, SecretString serviceAccountJson, String endpoint, String tokenEndpoint) {
        public boolean configured() {
            return projectId != null && !projectId.isBlank()
                    && serviceAccountJson != null && !serviceAccountJson.isEmpty();
        }
    }

    /**
     * @param teamId     Apple developer team id
     * @param keyId      the id of the .p8 signing key
     * @param privateKey the .p8 contents (PEM, or base64 of it)
     * @param bundleId   the app's bundle id, sent as {@code apns-topic}
     * @param sandbox    development builds register against the sandbox environment
     * @param endpoint   override for tests
     */
    public record Apns(String teamId, String keyId, SecretString privateKey, String bundleId, boolean sandbox,
                       String endpoint) {
        public boolean configured() {
            return teamId != null && !teamId.isBlank() && keyId != null && !keyId.isBlank()
                    && privateKey != null && !privateKey.isEmpty()
                    && bundleId != null && !bundleId.isBlank();
        }

        public String baseUrl() {
            if (endpoint != null && !endpoint.isBlank()) {
                return endpoint;
            }
            return sandbox ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
        }
    }
}
