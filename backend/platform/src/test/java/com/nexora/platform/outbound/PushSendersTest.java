package com.nexora.platform.outbound;

import com.nexora.platform.config.SecretString;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.spec.ECGenParameterSpec;
import java.time.Clock;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * FCM and APNs against a local HTTP server standing in for the provider.
 *
 * <p>Real key material is generated per run and the signatures are real, so these prove the assertion and provider
 * tokens are well-formed and carry the right claims — the parts that fail silently against the real service with
 * nothing but a 401 to go on.
 */
@DisplayName("push senders")
class PushSendersTest {

    private HttpServer server;
    private String base;
    private final List<String> requests = new CopyOnWriteArrayList<>();
    private final AtomicInteger sendStatus = new AtomicInteger(200);
    private volatile String sendBody = "{\"name\":\"projects/p/messages/1\"}";

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/token", exchange -> {
            requests.add("TOKEN " + new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            respond(exchange, 200, "{\"access_token\":\"at-123\",\"expires_in\":3600}");
        });
        server.createContext("/", exchange -> {
            String auth = exchange.getRequestHeaders().getFirst("Authorization");
            requests.add(exchange.getRequestMethod() + " " + exchange.getRequestURI().getPath() + " auth=" + auth
                    + " topic=" + exchange.getRequestHeaders().getFirst("apns-topic")
                    + " body=" + new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            exchange.getResponseHeaders().add("apns-id", "apns-ref-1");
            respond(exchange, sendStatus.get(), sendBody);
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private static void respond(com.sun.net.httpserver.HttpExchange exchange, int status, String body)
            throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    private static String pem(byte[] der, String label) {
        return "-----BEGIN " + label + "-----\n" + Base64.getMimeEncoder().encodeToString(der)
                + "\n-----END " + label + "-----\n";
    }

    private FcmPushSender fcm() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        KeyPair pair = generator.generateKeyPair();
        String account = """
                {"type":"service_account","client_email":"push@test.iam.gserviceaccount.com",
                 "private_key":%s,"token_uri":"%s/token"}"""
                .formatted(new com.fasterxml.jackson.databind.ObjectMapper()
                        .writeValueAsString(pem(pair.getPrivate().getEncoded(), "PRIVATE KEY")), base);
        return new FcmPushSender(new PushProperties.Fcm("proj-1",
                // Base64, as it usually arrives through an environment variable.
                SecretString.of(Base64.getEncoder().encodeToString(account.getBytes(StandardCharsets.UTF_8))),
                base, null), HttpClient.newHttpClient(), Clock.systemUTC());
    }

    private ApnsPushSender apns() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        KeyPair pair = generator.generateKeyPair();
        return new ApnsPushSender(new PushProperties.Apns("TEAM123456", "KEY1234567",
                SecretString.of(pem(pair.getPrivate().getEncoded(), "PRIVATE KEY")), "com.nexora.app", false, base),
                HttpClient.newHttpClient(), Clock.systemUTC());
    }

    private static final PushSender.PushMessage MESSAGE = new PushSender.PushMessage(
            "Nexora", "Ankit reacted to your post", Map.of("notificationId", "n1"), "reaction:p1", 3);

    @Test
    void fcmExchangesASignedAssertionAndSends() throws Exception {
        PushSender.Result result = fcm().send("fcm-token-abc", MESSAGE);

        assertThat(result.outcome()).isEqualTo(PushSender.Outcome.SENT);
        assertThat(result.providerRef()).isEqualTo("projects/p/messages/1");

        String tokenRequest = requests.stream().filter(r -> r.startsWith("TOKEN")).findFirst().orElseThrow();
        String assertion = tokenRequest.substring(tokenRequest.indexOf("assertion=") + "assertion=".length());
        SignedJWT jwt = SignedJWT.parse(assertion);
        assertThat(jwt.getJWTClaimsSet().getIssuer()).isEqualTo("push@test.iam.gserviceaccount.com");
        assertThat(jwt.getJWTClaimsSet().getStringClaim("scope"))
                .isEqualTo("https://www.googleapis.com/auth/firebase.messaging");

        String send = requests.stream().filter(r -> r.startsWith("POST /v1/projects/proj-1")).findFirst()
                .orElseThrow();
        assertThat(send).contains("auth=Bearer at-123").contains("\"token\":\"fcm-token-abc\"")
                .contains("reaction:p1");
    }

    @Test
    void fcmReportsAnUnregisteredTokenAsInvalid() throws Exception {
        sendStatus.set(404);
        sendBody = "{\"error\":{\"status\":\"NOT_FOUND\",\"details\":[{\"errorCode\":\"UNREGISTERED\"}]}}";
        assertThat(fcm().send("dead", MESSAGE).outcome()).isEqualTo(PushSender.Outcome.INVALID_TOKEN);
    }

    @Test
    void fcmRetriesOnThrottling() throws Exception {
        sendStatus.set(429);
        sendBody = "{\"error\":{\"status\":\"RESOURCE_EXHAUSTED\"}}";
        assertThat(fcm().send("t", MESSAGE).outcome()).isEqualTo(PushSender.Outcome.RETRY);
    }

    @Test
    void apnsSignsAProviderTokenAndSetsTheTopic() throws Exception {
        String token = "a".repeat(64);
        PushSender.Result result = apns().send(token, MESSAGE);

        assertThat(result.outcome()).isEqualTo(PushSender.Outcome.SENT);
        assertThat(result.providerRef()).isEqualTo("apns-ref-1");
        String send = requests.getFirst();
        assertThat(send).startsWith("POST /3/device/" + token).contains("topic=com.nexora.app")
                .contains("\"badge\":3");
        // The headers are lower-case "authorization: bearer <jwt>" for APNs.
        assertThat(send).contains("auth=bearer ");
        String jwt = send.substring(send.indexOf("auth=bearer ") + 12, send.indexOf(" topic="));
        SignedJWT parsed = SignedJWT.parse(jwt);
        assertThat(parsed.getHeader().getKeyID()).isEqualTo("KEY1234567");
        assertThat(parsed.getJWTClaimsSet().getIssuer()).isEqualTo("TEAM123456");
    }

    @Test
    void apnsTreatsGoneAsInvalidAndNeverPutsABadTokenInAPath() throws Exception {
        sendStatus.set(410);
        sendBody = "{\"reason\":\"Unregistered\"}";
        assertThat(apns().send("b".repeat(64), MESSAGE).outcome()).isEqualTo(PushSender.Outcome.INVALID_TOKEN);

        requests.clear();
        assertThat(apns().send("../../etc", MESSAGE).outcome()).isEqualTo(PushSender.Outcome.INVALID_TOKEN);
        assertThat(requests).isEmpty();
    }
}
