package com.nexora.platform.outbound;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.ECDSASigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.interfaces.ECPrivateKey;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.regex.Pattern;

/**
 * Apple Push Notification service, token-based authentication, HTTP/2.
 *
 * <p>The provider token is an ES256 JWT that Apple accepts for up to an hour and rate-limits the <em>refresh</em>
 * of, so it is reused for fifty minutes rather than minted per request.
 */
public final class ApnsPushSender implements PushSender {

    private static final Pattern HEX_TOKEN = Pattern.compile("^[0-9a-fA-F]{64,200}$");
    private static final Duration TOKEN_REUSE = Duration.ofMinutes(50);

    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient http;
    private final Clock clock;
    private final PushProperties.Apns config;
    private final ECPrivateKey key;

    private volatile String providerToken;
    private volatile Instant providerTokenAt = Instant.EPOCH;

    public ApnsPushSender(PushProperties.Apns config, HttpClient http, Clock clock) {
        this.config = config;
        this.http = http;
        this.clock = clock;
        this.key = (ECPrivateKey) PemKeys.pkcs8(config.privateKey().reveal(), "EC");
    }

    @Override
    public String provider() {
        return "APNS";
    }

    @Override
    public Result send(String deviceToken, PushMessage message) {
        if (!HEX_TOKEN.matcher(deviceToken).matches()) {
            // Never put an unvalidated value into a URL path.
            return Result.of(Outcome.INVALID_TOKEN, "BadDeviceToken");
        }
        ObjectNode body = json.createObjectNode();
        ObjectNode aps = body.putObject("aps");
        ObjectNode alert = aps.putObject("alert");
        alert.put("title", message.title());
        alert.put("body", message.body());
        aps.put("sound", "default");
        if (message.badge() != null) {
            aps.put("badge", message.badge());
        }
        message.data().forEach(body::put);

        try {
            HttpRequest.Builder request = HttpRequest.newBuilder()
                    .uri(URI.create(config.baseUrl() + "/3/device/" + deviceToken))
                    .timeout(Duration.ofSeconds(10))
                    .header("authorization", "bearer " + providerToken())
                    .header("apns-topic", config.bundleId())
                    .header("apns-push-type", "alert")
                    .header("apns-priority", "10")
                    .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
            if (message.collapseKey() != null) {
                request.header("apns-collapse-id", message.collapseKey().substring(0,
                        Math.min(64, message.collapseKey().length())));
            }
            HttpResponse<String> response = http.send(request.build(), HttpResponse.BodyHandlers.ofString());
            return interpret(response);
        } catch (java.io.IOException e) {
            return Result.of(Outcome.RETRY, "APNS_NETWORK");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Result.of(Outcome.RETRY, "INTERRUPTED");
        } catch (Exception e) {
            return Result.of(Outcome.FAILED, "APNS_SIGNING");
        }
    }

    private Result interpret(HttpResponse<String> response) {
        int status = response.statusCode();
        if (status == 200) {
            return Result.sent(response.headers().firstValue("apns-id").orElse(null));
        }
        String reason = reason(response.body());
        if (status == 410 || "BadDeviceToken".equals(reason) || "Unregistered".equals(reason)
                || "DeviceTokenNotForTopic".equals(reason)) {
            return Result.of(Outcome.INVALID_TOKEN, reason == null ? "Unregistered" : reason);
        }
        if (status == 403 && "ExpiredProviderToken".equals(reason)) {
            providerTokenAt = Instant.EPOCH;
            return Result.of(Outcome.RETRY, reason);
        }
        if (status == 429 || status >= 500) {
            return Result.of(Outcome.RETRY, reason == null ? "APNS_" + status : reason);
        }
        return Result.of(Outcome.FAILED, reason == null ? "APNS_" + status : reason);
    }

    private String reason(String body) {
        try {
            JsonNode node = json.readTree(body);
            return node.path("reason").asText(null);
        } catch (Exception e) {
            return null;
        }
    }

    private synchronized String providerToken() throws Exception {
        Instant now = clock.instant();
        if (providerToken != null && now.isBefore(providerTokenAt.plus(TOKEN_REUSE))) {
            return providerToken;
        }
        SignedJWT jwt = new SignedJWT(
                new JWSHeader.Builder(JWSAlgorithm.ES256).keyID(config.keyId()).build(),
                new JWTClaimsSet.Builder().issuer(config.teamId()).issueTime(Date.from(now)).build());
        jwt.sign(new ECDSASigner(key));
        providerToken = jwt.serialize();
        providerTokenAt = now;
        return providerToken;
    }
}
