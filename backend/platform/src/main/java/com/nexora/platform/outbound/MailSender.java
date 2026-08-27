package com.nexora.platform.outbound;

import java.util.Map;

/**
 * Outbound transactional mail.
 *
 * <p>A port, not an implementation. Verification codes, password-reset links and new-device alerts are
 * the only mail the {@code auth} module sends, and it must not know whether that goes to SES, to a
 * local log, or nowhere at all.
 *
 * <h2>The {@code log} provider is not a stub</h2>
 * {@link LoggingMailSender} is selected by {@code nexora.providers.mail=log} and is the default for
 * local development and CI. It genuinely delivers the message — to the application log, where a
 * developer can read the code and continue the flow. That is different from a method that silently
 * returns: the flow works end to end, the code is real, and nothing pretends an email left the
 * building.
 *
 * <p>There is no {@code noop} mail provider. A capability that cannot deliver must fail loudly rather
 * than let a user wait for a code that will never arrive.
 */
public interface MailSender {

    /**
     * Sends a message.
     *
     * @param message what to send
     * @throws MailDeliveryException when delivery definitively failed. The caller decides whether that
     *                               fails the request — for a verification code it does, because
     *                               returning success would leave the user waiting forever
     */
    void send(MailMessage message);

    /** The provider name, surfaced in {@code /actuator/info} so it is obvious what is configured. */
    String providerName();

    /**
     * A transactional message.
     *
     * @param to        recipient address
     * @param template  template identifier, e.g. {@code auth.email-verification}
     * @param subject   already localised
     * @param variables template variables. <b>Never</b> put a raw password or session token here
     * @param locale    BCP 47 tag used to resolve the template
     */
    record MailMessage(
            String to,
            String template,
            String subject,
            Map<String, String> variables,
            String locale
    ) {
        public MailMessage {
            variables = variables == null ? Map.of() : Map.copyOf(variables);
        }

        /** Never prints the recipient or the variables — both are PII. */
        @Override
        public String toString() {
            return "MailMessage[template=%s, locale=%s]".formatted(template, locale);
        }
    }

    /** Delivery failed in a way the caller must handle. */
    class MailDeliveryException extends RuntimeException {
        public MailDeliveryException(String message, Throwable cause) {
            super(message, cause);
        }

        public MailDeliveryException(String message) {
            super(message);
        }
    }
}
