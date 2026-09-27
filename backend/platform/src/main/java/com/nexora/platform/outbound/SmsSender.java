package com.nexora.platform.outbound;

import java.util.Map;

/**
 * Outbound text messages. Used for exactly two things: proving a phone number belongs to somebody, and signing in
 * with it. Nothing promotional, nothing carrying content from another user.
 *
 * <p>Selected by {@code nexora.providers.sms}:
 * <ul>
 *   <li>{@code log} — writes the message to the application log. The default locally and in CI; refused in staging
 *       and production for the same reason the {@code log} mail provider is.</li>
 *   <li>{@code twilio} — Twilio's Messages API.</li>
 *   <li>{@code sns} — Amazon SNS direct publish, authenticated with the task's IAM role.</li>
 *   <li>{@code disabled} — no SMS at all. Every phone feature reports itself unavailable rather than accepting a
 *       number it cannot text.</li>
 * </ul>
 */
public interface SmsSender {

    /**
     * Queues a message. Delivery is asynchronous and retried; see {@link OutboundDispatcher}.
     *
     * @throws SmsDeliveryException when the message cannot even be queued (no provider, queue full)
     */
    void send(SmsMessage message);

    String providerName();

    /** False only for {@code disabled}. Phone features are offered exactly when this is true. */
    default boolean available() {
        return true;
    }

    /**
     * @param to        E.164, already validated by {@code identity}
     * @param template  template name under {@code sms/}, e.g. {@code auth.phone-sign-in}
     * @param variables template variables. The code is here and nowhere else
     * @param locale    BCP 47 tag used to pick the translation
     */
    record SmsMessage(String to, String template, Map<String, String> variables, String locale) {
        public SmsMessage {
            variables = variables == null ? Map.of() : Map.copyOf(variables);
        }

        /** Never prints the number or the variables. */
        @Override
        public String toString() {
            return "SmsMessage[template=%s, locale=%s]".formatted(template, locale);
        }
    }

    class SmsDeliveryException extends RuntimeException {
        public SmsDeliveryException(String message) {
            super(message);
        }

        public SmsDeliveryException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
