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
     * Sends the new-device sign-in code.
     *
     * <p>Names the device the attempt came from (platform and app version only — no address, no city) so the owner
     * can tell "that's my new phone" from "that's not me", and tells them what to do in the second case. Unlike the
     * new-device alert this one throws on failure: without the mail there is no way to finish signing in, and the
     * caller needs to know.
     */
    public void sendDeviceVerificationCode(String address, String code, Duration validFor, ClientContext client,
                                           String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("code", code);
        variables.put("validForMinutes", String.valueOf(validFor.toMinutes()));
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());
        variables.put("platform", client.platform() == null ? "an unknown device" : client.platform());
        variables.put("appVersion", client.appVersion() == null ? "" : client.appVersion());

        mail.send(new MailSender.MailMessage(
                address,
                "auth.device-verification",
                "Confirm it's you signing in to %s".formatted(branding.productName()),
                variables,
                locale));
    }

    /**
     * Sends the confirmation code to the address somebody wants to move <em>to</em>.
     *
     * <p>Distinct from {@link #sendEmailVerificationCode} despite carrying the same code, because the two
     * mails have to say different things. A verification code arrives in a mailbox its owner just handed us; a
     * contact-change code may arrive in a mailbox whose owner has no idea why, and that mail needs to say what
     * is being attempted and that ignoring it is sufficient to refuse.
     */
    public void sendContactChangeCode(String address, String code, Duration validFor, String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("code", code);
        variables.put("validForMinutes", String.valueOf(validFor.toMinutes()));
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());

        mail.send(new MailSender.MailMessage(
                address,
                "auth.contact-change-code",
                "Confirm your new %s email address".formatted(branding.productName()),
                variables,
                locale));
    }

    /**
     * Tells the <b>old</b> address that a change was requested or completed.
     *
     * <p>This is the security control, not a courtesy. An attacker who has a session moves the address and the
     * real owner loses every recovery path at once — so the one mail that must always be sent is the one to the
     * address being moved away from, and it must go out on the <em>request</em> as well as on the completion.
     * Notifying only on completion would tell them after the door had already closed.
     *
     * <p>Carries no part of the new address. The old mailbox may now be a stranger's, and echoing the target
     * address into it would turn this alert into a way to learn where an account was moved. The recovery link
     * is the actionable part, and it works from the old address because the change record retains what was
     * replaced.
     *
     * @param completed false for "this was requested", true for "this has happened"
     */
    public void sendContactChangeAlert(String address, boolean completed, String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());
        variables.put("recoverUrl", branding.webBaseUrl() + "/recover");
        variables.put("securityUrl", branding.webBaseUrl() + "/settings/security");

        mail.send(new MailSender.MailMessage(
                address,
                completed ? "auth.contact-change-completed" : "auth.contact-change-requested",
                completed
                        ? "The email address on your %s account was changed"
                                .formatted(branding.productName())
                        : "Someone is changing the email address on your %s account"
                                .formatted(branding.productName()),
                variables,
                locale));
    }

    /**
     * Tells the primary email that a phone number was added (or replaced) or removed.
     *
     * <p>Mail rather than a text to the old number: the mailbox is the account's recovery channel, and a number
     * being moved is exactly the step a SIM-swap takeover takes. Only the last two digits are included — enough for
     * the owner to recognise their own number, not enough to hand a stranger reading the mailbox a phone number.
     */
    public void sendPhoneChangeAlert(String address, boolean added, String lastDigits, String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());
        variables.put("lastDigits", lastDigits);
        variables.put("securityUrl", branding.webBaseUrl() + "/settings/security");

        mail.send(new MailSender.MailMessage(
                address,
                added ? "auth.phone-added" : "auth.phone-removed",
                added
                        ? "A phone number was added to your %s account".formatted(branding.productName())
                        : "The phone number on your %s account was removed".formatted(branding.productName()),
                variables,
                locale));
    }

    /** Tells the primary email that a Google or Apple account was connected or disconnected. */
    public void sendConnectedAccountAlert(String address, boolean connected, String providerName, String locale) {
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());
        variables.put("providerName", providerName);
        variables.put("securityUrl", branding.webBaseUrl() + "/settings/security");

        mail.send(new MailSender.MailMessage(
                address,
                connected ? "auth.account-connected" : "auth.account-disconnected",
                connected
                        ? "%s was connected to your %s account".formatted(providerName, branding.productName())
                        : "%s was disconnected from your %s account".formatted(providerName, branding.productName()),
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

    public String productName() {
        return branding.productName();
    }

    /** The configured provider name, for {@code /actuator/info} and for the meta config endpoint. */
    public String providerName() {
        return mail.providerName();
    }
}
