package com.nexora.platform.outbound;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

import java.util.stream.Collectors;

/**
 * The {@code log} SMS provider: writes the text to the application log, in the same block format the {@code log}
 * mail provider uses so the same tooling reads both.
 *
 * <p>Refused in staging and production. A one-time code in log aggregation is a credential leak, and a user waiting
 * for a text that will never arrive is a support ticket.
 */
@Service
@ConditionalOnProperty(name = "nexora.providers.sms", havingValue = "log", matchIfMissing = true)
public class LoggingSmsSender implements SmsSender {

    private static final Logger log = LoggerFactory.getLogger(LoggingSmsSender.class);

    private final SmsRenderer renderer;

    public LoggingSmsSender(NexoraProperties properties, SmsRenderer renderer) {
        if (properties.env().isProductionLike()) {
            throw new IllegalStateException("nexora.providers.sms=log is refused in " + properties.env()
                    + ". Codes would be written to the application log and no text would be sent. "
                    + "Configure twilio or sns, or set NEXORA_SMS_PROVIDER=disabled.");
        }
        this.renderer = renderer;
        log.warn("SMS provider is 'log'. Texts are written to this log, not delivered.");
    }

    @Override
    public void send(SmsMessage message) {
        String body = renderer.render(message);
        String variables = message.variables().entrySet().stream()
                .map(entry -> "  %s = %s".formatted(entry.getKey(), entry.getValue()))
                .collect(Collectors.joining("\n"));
        log.info("""

                        ---------------------------------------------------------------- SMS (log provider)
                        to       : {}
                        template : {}
                        locale   : {}
                        length   : {}
                        variables:
                        {}
                        ----------------------------------------------------------------""",
                message.to(), message.template(), message.locale(), body.length(),
                variables.isEmpty() ? "  (none)" : variables);
    }

    @Override
    public String providerName() {
        return "log";
    }
}
