package com.nexora.platform.outbound;

import com.nexora.platform.config.SecretString;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.sns.SnsClient;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Twilio and SNS against a local HTTP server standing in for the provider, and the renderer they share.
 */
@DisplayName("SMS senders")
class SmsSendersTest {

    private static final String SID = "AC" + "0123456789abcdef".repeat(2);

    private HttpServer server;
    private String base;
    private final List<String> requests = new CopyOnWriteArrayList<>();
    private final AtomicInteger status = new AtomicInteger(201);
    private volatile String responseBody = "{\"sid\":\"SM1\"}";

    private final SmsRenderer renderer = new SmsRenderer("Nexora", "nexora.example");

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            requests.add(exchange.getRequestMethod() + " " + exchange.getRequestURI().getPath()
                    + " auth=" + exchange.getRequestHeaders().getFirst("Authorization")
                    + " type=" + exchange.getRequestHeaders().getFirst("Content-Type")
                    + " body=" + body);
            String contentType = exchange.getRequestHeaders().getFirst("Content-Type");
            String reply = responseBody;
            String replyType = "application/json";
            if (contentType != null && contentType.contains("x-www-form-urlencoded") && body.contains("Action=Publish")) {
                // SNS query protocol.
                reply = "<PublishResponse xmlns=\"http://sns.amazonaws.com/doc/2010-03-31/\"><PublishResult>"
                        + "<MessageId>m-1</MessageId></PublishResult><ResponseMetadata><RequestId>r-1</RequestId>"
                        + "</ResponseMetadata></PublishResponse>";
                replyType = "text/xml";
            } else if (contentType != null && contentType.contains("amz-json")) {
                reply = "{\"MessageId\":\"m-1\"}";
                replyType = contentType;
            }
            byte[] bytes = reply.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", replyType);
            exchange.sendResponseHeaders(status.get(), bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private TwilioSmsSender twilio(String messagingService, String from) {
        return new TwilioSmsSender(new SmsProperties.Twilio(SID, SecretString.of("auth-token-1"), from,
                messagingService, base), renderer, HttpClient.newHttpClient(), null);
    }

    private static final SmsSender.SmsMessage SIGN_IN = new SmsSender.SmsMessage(
            "+919876543210", "auth.phone-sign-in", Map.of("code", "123456", "validForMinutes", "10"), "en-IN");

    @Test
    void rendersTheCodeAndTheOriginBoundLine() {
        String text = renderer.render(SIGN_IN);
        assertThat(text).startsWith("123456 is your Nexora sign-in code").endsWith("@nexora.example #123456");
        assertThat(renderer.render(new SmsSender.SmsMessage("+919876543210", "auth.phone-sign-in",
                Map.of("code", "123456", "validForMinutes", "10"), "hi-IN"))).contains("साइन-इन");
        assertThatThrownBy(() -> renderer.render(new SmsSender.SmsMessage("+1", "auth.nope", Map.of(), "en")))
                .isInstanceOf(SmsSender.SmsDeliveryException.class);
    }

    @Test
    void twilioPostsAFormWithBasicAuthAndPrefersTheMessagingService() {
        twilio("MG123", "+15550001111").transmit("+919876543210", renderer.render(SIGN_IN));

        String request = requests.getFirst();
        assertThat(request).startsWith("POST /2010-04-01/Accounts/" + SID + "/Messages.json");
        String expectedAuth = java.util.Base64.getEncoder()
                .encodeToString((SID + ":auth-token-1").getBytes(StandardCharsets.UTF_8));
        assertThat(request).contains("auth=Basic " + expectedAuth);
        String form = URLDecoder.decode(request.substring(request.indexOf("body=") + 5), StandardCharsets.UTF_8);
        assertThat(form).contains("To=+919876543210").contains("MessagingServiceSid=MG123")
                .doesNotContain("From=").contains("123456 is your Nexora sign-in code");
    }

    @Test
    void twilioDoesNotRetryANumberItRefused() {
        status.set(400);
        responseBody = "{\"code\":21211,\"message\":\"The 'To' number +91... is not valid\"}";
        assertThatThrownBy(() -> twilio(null, "+15550001111").transmit("+919876543210", "x"))
                .isInstanceOf(OutboundDispatcher.PermanentFailure.class)
                .hasMessageContaining("21211")
                // The provider's message can echo the number; only the code is kept.
                .hasMessageNotContaining("+91");

        status.set(503);
        assertThatThrownBy(() -> twilio(null, "+15550001111").transmit("+919876543210", "x"))
                .isInstanceOf(SmsSender.SmsDeliveryException.class);
    }

    @Test
    void twilioRefusesToStartWithoutASender() {
        assertThatThrownBy(() -> new TwilioSmsSender(new SmsProperties.Twilio(SID, SecretString.of("t"), null, null,
                base), renderer, HttpClient.newHttpClient(), null))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new TwilioSmsSender(new SmsProperties.Twilio("not-a-sid", SecretString.of("t"),
                "+1555", null, base), renderer, HttpClient.newHttpClient(), null))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void snsPublishesTransactionalWithTheDltIds() {
        SmsProperties.Sns config = new SmsProperties.Sns("ap-south-1", "NEXORA", null, "1101000000000001",
                "auth.phone-sign-in=1107000000000002, auth.phone-verification=1107000000000003", base);
        SnsClient client = SnsClient.builder()
                .region(Region.AP_SOUTH_1)
                .endpointOverride(URI.create(base))
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("a", "b")))
                .build();
        new SnsSmsSender(config, renderer, client, null).transmit(SIGN_IN, renderer.render(SIGN_IN));

        String request = URLDecoder.decode(requests.getFirst(), StandardCharsets.UTF_8);
        assertThat(request).contains("+919876543210").contains("Transactional")
                .contains("1101000000000001").contains("1107000000000002").doesNotContain("1107000000000003")
                .contains("NEXORA").contains("123456 is your Nexora sign-in code");
    }

    @Test
    void allowedPrefixesAreTheCountryPolicy() {
        SmsProperties india = new SmsProperties(List.of("+91", " "), null, null);
        assertThat(india.allows("+919876543210")).isTrue();
        assertThat(india.allows("+14155550100")).isFalse();
        assertThat(new SmsProperties(List.of(), null, null).allows("+14155550100")).isTrue();
    }
}
