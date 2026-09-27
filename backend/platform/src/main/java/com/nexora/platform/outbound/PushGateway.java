package com.nexora.platform.outbound;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.net.http.HttpClient;
import java.time.Clock;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * The configured push providers, by name.
 *
 * <p>A provider exists here exactly when its credentials do. {@code nexora.providers.push=noop} turns every
 * provider off regardless — the escape hatch during an incident with a provider.
 */
@Component
public class PushGateway {

    private static final Logger log = LoggerFactory.getLogger(PushGateway.class);

    private final Map<String, PushSender> senders = new LinkedHashMap<>();

    @org.springframework.beans.factory.annotation.Autowired
    public PushGateway(NexoraProperties properties, PushProperties push, Clock clock) {
        if ("noop".equalsIgnoreCase(properties.providers().push())) {
            log.info("Push is disabled (nexora.providers.push=noop)");
            return;
        }
        HttpClient http = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_2)
                .connectTimeout(Duration.ofSeconds(5))
                .build();
        if (push.fcm().configured()) {
            senders.put("FCM", new FcmPushSender(push.fcm(), http, clock));
        }
        if (push.apns().configured()) {
            senders.put("APNS", new ApnsPushSender(push.apns(), http, clock));
        }
        log.info("Push providers configured: {}", senders.isEmpty() ? "none" : senders.keySet());
    }

    /** For tests: a gateway over explicit senders. */
    public PushGateway(Map<String, PushSender> senders) {
        this.senders.putAll(senders);
    }

    public Optional<PushSender> sender(String provider) {
        return Optional.ofNullable(senders.get(provider));
    }

    public Set<String> providers() {
        return Set.copyOf(senders.keySet());
    }

    public boolean available() {
        return !senders.isEmpty();
    }
}
