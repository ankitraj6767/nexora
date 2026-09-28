package com.nexora.users.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.outbound.MailSender;
import com.nexora.users.api.DataExportEvents;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.FormatStyle;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Emails the account holder when their data export is ready.
 *
 * <h2>A transactional mail, not a notification email</h2>
 * Sent through {@link MailSender} with its own template, the way {@code AuthMailer} sends account mail, rather than
 * as the generic {@code notifications.activity} email. The in-app notification ({@code DATA_REQUEST_READY}) is
 * written by {@code notifications} from the same event, and that category is marked as carrying its own email so
 * the person gets one mail, not two. Two reasons for this split:
 *
 * <ul>
 *   <li>The person asked for this, once, and is waiting on it. It is the answer to a data-rights request, not
 *       activity — it should arrive regardless of how they have set activity email.</li>
 *   <li>It works with the {@code log} mail provider and with Mailpit. The notification email path deliberately
 *       queues nothing when the provider is {@code log}; this mail goes to the log instead, where a developer can
 *       see the flow end to end.</li>
 * </ul>
 *
 * <h2>No link to the archive, ever</h2>
 * The mail links to the settings page. The download URL is a bearer capability for a complete copy of the account,
 * minted per request after a password confirmation and alive for fifteen minutes; a mailbox is exactly where it must
 * not be, because a mailbox is the thing an account takeover usually starts with.
 *
 * <h2>Failure retries through the outbox</h2>
 * A {@link MailSender.MailDeliveryException} is rethrown so the drain worker retries the event and, eventually,
 * dead-letters it. A retry re-runs the notification handler too, which is idempotent on (recipient, category,
 * target). An account with no primary email (phone-only) is not an error: there is nobody to mail, and the in-app
 * notification still arrives.
 */
@Component
public class DataExportReadyMailer implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(DataExportReadyMailer.class);

    static final String TEMPLATE = "users.export-ready";

    private final AccountDirectory accounts;
    private final MailSender mail;
    private final NexoraProperties.Branding branding;

    public DataExportReadyMailer(AccountDirectory accounts, MailSender mail, NexoraProperties properties) {
        this.accounts = accounts;
        this.mail = mail;
        this.branding = properties.branding();
    }

    @Override
    public Set<String> handles() {
        return Set.of(DataExportEvents.ExportReady.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID userId = uuid(payload.path("subjectUserId"));
        if (userId == null) {
            log.warn("DataExportReady event {} has no subject; no email sent", event.getId());
            return;
        }
        Optional<AccountDirectory.Account> account = accounts.findById(userId);
        Optional<String> address = accounts.primaryEmailAddress(userId);
        if (account.isEmpty() || address.isEmpty()) {
            log.info("Export-ready email skipped for {}: no account or no primary email", userId);
            return;
        }

        String locale = account.get().locale();
        Map<String, String> variables = new LinkedHashMap<>();
        variables.put("productName", branding.productName());
        variables.put("supportEmail", branding.supportEmail());
        variables.put("settingsUrl", branding.webBaseUrl() + "/settings/account");
        variables.put("securityUrl", branding.webBaseUrl() + "/settings/security");
        variables.put("availableUntil",
                formatExpiry(instant(payload.path("availableUntil")), locale, account.get().timezone()));

        mail.send(new MailSender.MailMessage(
                address.get(),
                TEMPLATE,
                "Your %s data export is ready".formatted(branding.productName()),
                variables,
                locale));
        log.info("Export-ready email sent for request {}", uuid(payload.path("requestId")));
    }

    /**
     * The expiry in the person's own timezone and language, or UTC when either is unknown.
     *
     * <p>Rendered as a date and time rather than "in 7 days", because the mail may be read days after it was sent
     * and a relative time would be wrong by then.
     */
    static String formatExpiry(Instant at, String locale, String timezone) {
        if (at == null) {
            return "seven days after it was produced";
        }
        ZoneId zone = ZoneOffset.UTC;
        if (timezone != null && !timezone.isBlank()) {
            try {
                zone = ZoneId.of(timezone);
            } catch (DateTimeException e) {
                zone = ZoneOffset.UTC;
            }
        }
        Locale language = locale == null || locale.isBlank() ? Locale.ENGLISH : Locale.forLanguageTag(locale);
        return DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
                .withLocale(language)
                .withZone(zone)
                .format(at) + " (" + zone.getId() + ")";
    }

    private static UUID uuid(JsonNode node) {
        if (node == null || !node.isTextual()) {
            return null;
        }
        try {
            return UUID.fromString(node.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** Accepts both ISO-8601 text and Jackson's decimal-seconds form, whichever the publisher's mapper wrote. */
    static Instant instant(JsonNode node) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return null;
        }
        try {
            if (node.isNumber()) {
                BigDecimal seconds = node.decimalValue();
                long whole = seconds.longValue();
                long nanos = seconds.subtract(BigDecimal.valueOf(whole)).movePointRight(9).longValue();
                return Instant.ofEpochSecond(whole, nanos);
            }
            return Instant.parse(node.asText());
        } catch (RuntimeException e) {
            return null;
        }
    }
}
