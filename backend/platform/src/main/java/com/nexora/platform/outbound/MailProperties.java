package com.nexora.platform.outbound;

import com.nexora.platform.config.SecretString;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Where mail comes from and how it leaves.
 *
 * <p>Separate from {@code NexoraProperties} because only the mail providers read it, and a provider that is not
 * selected should not make the whole application's configuration invalid by lacking an SMTP password.
 *
 * @param from     the envelope and header sender. Must be a domain with SPF/DKIM configured for the chosen
 *                 provider, or receiving servers will file every verification code as spam
 * @param fromName the display name, from branding by default
 * @param smtp     used when {@code nexora.providers.mail=smtp} (also the right choice for SES's SMTP interface,
 *                 Postmark, Mailgun, SendGrid and Mailpit locally)
 * @param ses      used when {@code nexora.providers.mail=ses}: the SES v2 API with the task's IAM role, so no
 *                 password exists to leak
 */
@ConfigurationProperties(prefix = "nexora.mail")
public record MailProperties(String from, String fromName, Smtp smtp, Ses ses) {

    public MailProperties {
        from = blank(from) ? "no-reply@nexora.example" : from.strip();
        fromName = blank(fromName) ? "Nexora" : fromName.strip();
        smtp = smtp == null ? new Smtp(null, 0, null, null, false) : smtp;
        ses = ses == null ? new Ses(null, null) : ses;
    }

    /**
     * @param starttls require STARTTLS. False only for a local catcher like Mailpit; the SMTP provider refuses to
     *                 start without it in staging or production, because a verification code sent in clear text
     *                 is a credential on the wire
     */
    public record Smtp(String host, int port, String username, SecretString password, boolean starttls) {
        public Smtp {
            port = port <= 0 ? 587 : port;
            password = password == null ? SecretString.empty() : password;
        }
    }

    /**
     * @param region            AWS region of the verified SES identity
     * @param configurationSet  optional SES configuration set, for bounce and complaint events
     */
    public record Ses(String region, String configurationSet) {
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }
}
