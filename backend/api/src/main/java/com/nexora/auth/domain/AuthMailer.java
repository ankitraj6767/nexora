package com.nexora.auth.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.outbound.MailSender;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The four emails authentication sends.
 *
 * <p>Collected in one class so the complete set is reviewable in one place — which matters because each
 * one is a decision about what we are willing to disclose to whoever controls that mailbox.
 *
 * <ul>
 *   <li><b>Verification code.</b> Contains a code and nothing about the account.</li>
 *   <li><b>Duplicate-signup notice.</b> Sent when someone tries to register with an address that already
 *       belongs to a verified account. The API returns the same {@code 202} either way, so this email is
 *       the only place the difference is visible — and it goes to the person who owns the address, which
 *       is exactly who should know.</li>
 *   <li><b>Password reset.</b> A single-use link. Always sent to a real address only; a request for an
 *       unknown address sends nothing and still returns {@code 202}.</li>
 *   <li><b>New-device alert.</b> Sent after a successful sign-in from a device that has never
 *       authenticated for this account.</li>
 * </ul>
 *
 * <p>No email carries a session token, a password, or the account's other contact points.
 */
@Component
public class AuthMailer {

    private static final Logger log = LoggerFactory.getLogger(AuthMailer.class);

    private final MailSender mail;
    private final NexoraProperties.Branding branding;

    public AuthMailer(MailSender mail, NexoraProperties properties) {
        this.mail = mail;
        this.branding = properties.branding();
    }

    public void sendEmailVerificationCode(String address, String code, Duration validFor, String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("code", code);
        variables.put("validForMinutes", String.valueOf(validFor.toMinutes()));
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());

        mail.send(new MailSender.MailMessage(
                address,
                "auth.email-verification",
                "Your %s verification code".formatted(branding.productName()),
                variables,
                locale));
    }

    /**
     * Tells the owner of an address that somebody tried to register with it.
     *
     * <p>Deliberately does not include the attempted handle or any client detail. The useful information
     * is "this happened, and here is how to secure your account"; anything more would let a stranger use
     * signup to send a chosen string to an arbitrary mailbox.
     */
    public void sendDuplicateSignupNotice(String address, String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("signInUrl", branding.webBaseUrl() + "/login");
        variables.put("resetUrl", branding.webBaseUrl() + "/forgot-password");
        variables.put("supportEmail", branding.supportEmail());

        mail.send(new MailSender.MailMessage(
                address,
                "auth.duplicate-signup",
                "Someone tried to sign up with your email",
                variables,
                locale));
    }

    public void sendPasswordResetLink(String address, String token, Duration validFor, String locale) {
        String url = "%s/reset-password?token=%s".formatted(
                branding.webBaseUrl(), URLEncoder.encode(token, StandardCharsets.UTF_8));

        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("resetUrl", url);
        variables.put("validForMinutes", String.valueOf(validFor.toMinutes()));
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());

        mail.send(new MailSender.MailMessage(
                address,
                "auth.password-reset",
                "Reset your %s password".formatted(branding.productName()),
                variables,
                locale));
    }

    /**
     * New-device alert.
     *
     * <p>Failure here is logged, never propagated. The sign-in has already succeeded; throwing would
     * hand the user a failed login for an email problem, and the alert is a notification rather than a
     * gate.
     */
    public void sendNewDeviceAlert(String address, ClientContext client, String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("platform", client.platform() == null ? "unknown device" : client.platform());
        variables.put("appVersion", client.appVersion() == null ? "unknown" : client.appVersion());
        variables.put("approximateCity",
                client.approximateCity() == null ? "an unrecognised location" : client.approximateCity());
        variables.put("sessionsUrl", branding.webBaseUrl() + "/settings/security/sessions");
        variables.put("supportEmail", branding.supportEmail());

        try {
            mail.send(new MailSender.MailMessage(
                    address,
                    "auth.new-device",
                    "New sign-in to your %s account".formatted(branding.productName()),
                    variables,
                    locale));
        } catch (RuntimeException e) {
            log.warn("Could not send the new-device alert: {}", e.getMessage());
        }
    }

    /** The configured provider name, for {@code /actuator/info} and for the meta config endpoint. */
    public String providerName() {
        return mail.providerName();
    }
}
