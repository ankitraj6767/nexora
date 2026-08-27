package com.nexora.platform.outbound;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

import java.util.Map;
import java.util.stream.Collectors;

/**
 * The {@code log} mail provider: writes the message to the application log.
 *
 * <p>This is the default for local development and CI, and it makes the whole verification flow usable
 * without an SMTP account. A developer runs signup, reads the six-digit code out of the log, and
 * finishes the flow — the code is real, the challenge row is real, the expiry and attempt cap are real.
 *
 * <p>It <b>refuses to exist</b> in staging or production. Silently logging verification codes in a real
 * environment would be both a security incident (codes in log aggregation) and a product failure (no
 * user ever receives one), so {@link com.nexora.platform.config.StartupSafetyValidator} treats it as a
 * boot-blocking misconfiguration there.
 */
@Service
@ConditionalOnProperty(name = "nexora.providers.mail", havingValue = "log", matchIfMissing = true)
public class LoggingMailSender implements MailSender {

    private static final Logger log = LoggerFactory.getLogger(LoggingMailSender.class);

    public LoggingMailSender(NexoraProperties properties) {
        if (properties.env().isProductionLike()) {
            throw new IllegalStateException(
                    "nexora.providers.mail=log is refused in " + properties.env()
                            + ". Verification codes would be written to the application log and no "
                            + "user would ever receive one. Configure a real mail provider.");
        }
        log.warn("Mail provider is 'log'. Messages are written to this log, not delivered.");
    }

    @Override
    public void send(MailMessage message) {
        String rendered = message.variables().entrySet().stream()
                .map(entry -> "  %s = %s".formatted(entry.getKey(), entry.getValue()))
                .collect(Collectors.joining("\n"));

        log.info("""

                        ---------------------------------------------------------------- MAIL (log provider)
                        to       : {}
                        template : {}
                        subject  : {}
                        locale   : {}
                        variables:
                        {}
                        ----------------------------------------------------------------""",
                message.to(), message.template(), message.subject(), message.locale(),
                rendered.isEmpty() ? "  (none)" : rendered);
    }

    @Override
    public String providerName() {
        return "log";
    }

    /** Convenience for call sites that only need one variable. */
    public static Map<String, String> vars(String key, String value) {
        return Map.of(key, value);
    }
}
