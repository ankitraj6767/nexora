package com.nexora.platform.outbound;

import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.RejectedExecutionException;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Twilio Messages API ({@code POST /2010-04-01/Accounts/{sid}/Messages.json}), over {@code java.net.http} rather
 * than the Twilio SDK — one form-encoded request does not justify a dependency tree.
 *
 * <p>A messaging service sid is preferred over a from-number when both are set: it carries sender pools, geographic
 * matching and the India DLT registration, none of which a bare number does.
 *
 * <p>4xx answers other than 429 are permanent (bad number, unverified trial destination, blocked country) and are
 * not retried — Twilio bills some failures per attempt, and retrying a refused number changes nothing.
 */
@Service
@ConditionalOnProperty(name = "nexora.providers.sms", havingValue = "twilio")
public class TwilioSmsSender implements SmsSender {

    private static final Logger log = LoggerFactory.getLogger(TwilioSmsSender.class);
    private static final Pattern ACCOUNT_SID = Pattern.compile("^AC[0-9a-fA-F]{32}$");

    private final SmsProperties.Twilio twilio;
    private final SmsRenderer renderer;
    private final HttpClient http;
    private final OutboundDispatcher<SmsMessage> dispatcher;

    @Autowired
    public TwilioSmsSender(SmsProperties properties, SmsRenderer renderer, ObjectProvider<MeterRegistry> meters) {
        this(properties.twilio(), renderer, HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build(),
                meters.getIfAvailable());
    }

    TwilioSmsSender(SmsProperties.Twilio twilio, SmsRenderer renderer, HttpClient http, MeterRegistry meters) {
        if (twilio.accountSid() == null || !ACCOUNT_SID.matcher(twilio.accountSid()).matches()) {
            throw new IllegalStateException("nexora.providers.sms=twilio needs TWILIO_ACCOUNT_SID (AC followed by 32 hex)");
        }
        if (twilio.authToken() == null || twilio.authToken().isEmpty()) {
            throw new IllegalStateException("nexora.providers.sms=twilio needs TWILIO_AUTH_TOKEN");
        }
        if (blank(twilio.messagingServiceSid()) && blank(twilio.fromNumber())) {
            throw new IllegalStateException(
                    "nexora.providers.sms=twilio needs TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM_NUMBER");
        }
        this.twilio = twilio;
        this.renderer = renderer;
        this.http = http;
        this.dispatcher = new OutboundDispatcher<>("sms", "twilio", meters, SmsMessage::template);
        log.info("SMS provider is Twilio ({})", blank(twilio.messagingServiceSid()) ? "from number" : "messaging service");
    }

    @Override
    public void send(SmsMessage message) {
        String body = renderer.render(message);
        try {
            dispatcher.submit(message, queued -> transmit(queued.to(), body));
        } catch (RejectedExecutionException e) {
            throw new SmsDeliveryException("SMS queue is full");
        }
    }

    /** Package-private and synchronous, so the test can assert on one request. */
    void transmit(String to, String body) {
        Map<String, String> form = new LinkedHashMap<>();
        form.put("To", to);
        if (!blank(twilio.messagingServiceSid())) {
            form.put("MessagingServiceSid", twilio.messagingServiceSid());
        } else {
            form.put("From", twilio.fromNumber());
        }
        form.put("Body", body);
        String encoded = form.entrySet().stream()
                .map(e -> URLEncoder.encode(e.getKey(), StandardCharsets.UTF_8) + "="
                        + URLEncoder.encode(e.getValue(), StandardCharsets.UTF_8))
                .collect(Collectors.joining("&"));
        String credentials = Base64.getEncoder().encodeToString(
                (twilio.accountSid() + ":" + twilio.authToken().reveal()).getBytes(StandardCharsets.UTF_8));

        HttpRequest request = HttpRequest.newBuilder(URI.create(
                        twilio.baseUrl() + "/2010-04-01/Accounts/" + twilio.accountSid() + "/Messages.json"))
                .timeout(Duration.ofSeconds(15))
                .header("Authorization", "Basic " + credentials)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(encoded))
                .build();
        HttpResponse<String> response;
        try {
            response = http.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw new SmsDeliveryException("Twilio unreachable", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new SmsDeliveryException("Interrupted", e);
        }
        int status = response.statusCode();
        if (status >= 200 && status < 300) {
            return;
        }
        // Twilio's error body carries a numeric code (21211 invalid number, 21408 region not enabled…). The code is
        // logged; the message text is not, because it can echo the destination number.
        String code = errorCode(response.body());
        if (status == 429 || status >= 500) {
            throw new SmsDeliveryException("Twilio " + status + " code=" + code);
        }
        throw new OutboundDispatcher.PermanentFailure("Twilio " + status + " code=" + code);
    }

    private static String errorCode(String body) {
        java.util.regex.Matcher matcher = Pattern.compile("\"code\"\\s*:\\s*(\\d+)").matcher(body == null ? "" : body);
        return matcher.find() ? matcher.group(1) : "?";
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }

    @Override
    public String providerName() {
        return "twilio";
    }

    @PreDestroy
    void shutdown() {
        dispatcher.close();
    }
}
