package com.nexora.platform.outbound;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

/**
 * {@code nexora.providers.sms=disabled}: the deployment has chosen not to send texts.
 *
 * <p>Not a silent no-op. {@link #available()} is false, so every phone feature reports itself unavailable and the
 * clients hide it; a caller that reaches {@link #send} anyway gets an exception rather than a code that never
 * arrives.
 */
@Service
@ConditionalOnProperty(name = "nexora.providers.sms", havingValue = "disabled")
public class DisabledSmsSender implements SmsSender {

    private static final Logger log = LoggerFactory.getLogger(DisabledSmsSender.class);

    public DisabledSmsSender() {
        log.info("SMS is disabled (nexora.providers.sms=disabled); phone numbers and phone sign-in are off");
    }

    @Override
    public void send(SmsMessage message) {
        throw new SmsDeliveryException("SMS is disabled");
    }

    @Override
    public String providerName() {
        return "disabled";
    }

    @Override
    public boolean available() {
        return false;
    }
}
