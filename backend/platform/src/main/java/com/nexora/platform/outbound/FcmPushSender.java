package com.nexora.platform.outbound;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;

/**
 * Firebase Cloud Messaging, HTTP v1 API.
 *
 * <p>Authenticates with a service-account key: a short-lived RS256 assertion is exchanged for an OAuth access token,
 * which is cached until a minute before it expires. No Firebase SDK — the whole integration is two HTTP calls, and
 * the SDK would bring a second HTTP stack and a global singleton app into the process.
 */
public final class FcmPushSender implements PushSender {

    private static final String SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient http;
    private final Clock clock;
    private final String projectId;
    private final String endpoint;
    private final String clientEmail;
    private final String tokenUri;
    private final PrivateKey key;

    private volatile String accessToken;
    private volatile Instant accessTokenExpiry = Instant.EPOCH;

    public FcmPushSender(PushProperties.Fcm config, HttpClient http, Clock clock) {
        this.http = http;
        this.clock = clock;
        this.projectId = config.projectId().strip();
        this.endpoint = blank(config.endpoint()) ? "https://fcm.googleapis.com" : config.endpoint();
        try {
            JsonNode account = json.readTree(PemKeys.unwrap(config.serviceAccountJson().reveal()));
            this.clientEmail = account.path("client_email").asText();
            this.tokenUri = !blank(config.tokenEndpoint()) ? config.tokenEndpoint()
                    : account.path("token_uri").asText("https://oauth2.googleapis.com/token");
            this.key = PemKeys.pkcs8(account.path("private_key").asText(), "RSA");
        } catch (Exception e) {
            throw new IllegalStateException("NEXORA_FCM_SERVICE_ACCOUNT_JSON is not a readable service-account key", e);
        }
        if (clientEmail.isBlank()) {
            throw new IllegalStateException("The FCM service account has no client_email");
        }
    }

    @Override
    public String provider() {
        return "FCM";
    }

    @Override
    public Result send(String deviceToken, PushMessage message) {
        String token;
        try {
            token = accessToken();
        } catch (Exception e) {
            return Result.of(Outcome.RETRY, "FCM_AUTH_UNAVAILABLE");
        }

        ObjectNode body = json.createObjectNode();
        ObjectNode msg = body.putObject("message");
        msg.put("token", deviceToken);
        ObjectNode notification = msg.putObject("notification");
        notification.put("title", message.title());
        notification.put("body", message.body());
        ObjectNode data = msg.putObject("data");
        message.data().forEach(data::put);
        ObjectNode android = msg.putObject("android");
        android.put("priority", "HIGH");
        if (message.collapseKey() != null) {
            android.put("collapse_key", message.collapseKey());
        }
        if (message.badge() != null) {
            msg.putObject("apns").putObject("payload").putObject("aps").put("badge", message.badge());
        }

        try {
            HttpResponse<String> response = http.send(HttpRequest.newBuilder()
                            .uri(URI.create(endpoint + "/v1/projects/" + projectId + "/messages:send"))
                            .timeout(Duration.ofSeconds(10))
                            .header("Authorization", "Bearer " + token)
                            .header("Content-Type", "application/json; charset=UTF-8")
                            .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            return interpret(response);
        } catch (java.io.IOException e) {
            return Result.of(Outcome.RETRY, "FCM_NETWORK");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Result.of(Outcome.RETRY, "INTERRUPTED");
        }
    }

    private Result interpret(HttpResponse<String> response) {
        int status = response.statusCode();
        if (status == 200) {
            try {
                return Result.sent(json.readTree(response.body()).path("name").asText(null));
            } catch (Exception e) {
                return Result.sent(null);
            }
        }
        String errorCode = errorCode(response.body());
        if (status == 404 || "UNREGISTERED".equals(errorCode)
                || (status == 400 && "INVALID_ARGUMENT".equals(errorCode))) {
            return Result.of(Outcome.INVALID_TOKEN, errorCode == null ? "UNREGISTERED" : errorCode);
        }
        if (status == 401) {
            // The cached token was rejected. Drop it so the next attempt re-authenticates.
            accessTokenExpiry = Instant.EPOCH;
            return Result.of(Outcome.RETRY, "FCM_UNAUTHENTICATED");
        }
        if (status == 429 || status >= 500) {
            return Result.of(Outcome.RETRY, "FCM_" + status);
        }
        return Result.of(Outcome.FAILED, errorCode == null ? "FCM_" + status : errorCode);
    }

    /** FCM puts the useful code in {@code error.details[].errorCode}, not in {@code error.status}. */
    private String errorCode(String body) {
        try {
            JsonNode error = json.readTree(body).path("error");
            for (JsonNode detail : error.path("details")) {
                if (detail.hasNonNull("errorCode")) {
                    return detail.get("errorCode").asText();
                }
            }
            return error.path("status").asText(null);
        } catch (Exception e) {
            return null;
        }
    }

    private synchronized String accessToken() throws Exception {
        Instant now = clock.instant();
        if (accessToken != null && now.isBefore(accessTokenExpiry.minusSeconds(60))) {
            return accessToken;
        }
        SignedJWT assertion = new SignedJWT(
                new JWSHeader.Builder(JWSAlgorithm.RS256).type(JOSEObjectType.JWT).build(),
                new JWTClaimsSet.Builder()
                        .issuer(clientEmail)
                        .audience(tokenUri)
                        .claim("scope", SCOPE)
                        .issueTime(Date.from(now))
                        .expirationTime(Date.from(now.plusSeconds(3600)))
                        .build());
        assertion.sign(new RSASSASigner(key));

        String form = "grant_type=" + URLEncoder.encode("urn:ietf:params:oauth:grant-type:jwt-bearer",
                StandardCharsets.UTF_8) + "&assertion=" + assertion.serialize();
        HttpResponse<String> response = http.send(HttpRequest.newBuilder()
                        .uri(URI.create(tokenUri))
                        .timeout(Duration.ofSeconds(10))
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .POST(HttpRequest.BodyPublishers.ofString(form))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) {
            throw new IllegalStateException("FCM token exchange returned " + response.statusCode());
        }
        JsonNode token = json.readTree(response.body());
        accessToken = token.path("access_token").asText();
        accessTokenExpiry = now.plusSeconds(token.path("expires_in").asLong(3600));
        return accessToken;
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }
}
