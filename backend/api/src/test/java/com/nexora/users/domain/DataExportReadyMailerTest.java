package com.nexora.users.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.outbound.MailSender;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.api.DataExportEvents;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The export-ready email: sent to the account holder, branded, and never carrying a way into the archive.
 */
@DisplayName("export-ready email")
class DataExportReadyMailerTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final UUID USER = Uuid7.generate();
    private static final UUID REQUEST = Uuid7.generate();

    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final MailSender mail = Mockito.mock(MailSender.class);
    private final NexoraProperties properties = PropertiesFixture.defaults();
    private final DataExportReadyMailer mailer = new DataExportReadyMailer(accounts, mail, properties);

    @Test
    @DisplayName("handles the event the export worker publishes")
    void handlesTheReadyEvent() {
        assertThat(mailer.handles()).containsExactly(DataExportEvents.ExportReady.TYPE);
    }

    @Test
    @DisplayName("links to the settings page and contains nothing that opens the archive")
    void sendsWithoutACapability() throws Exception {
        when(accounts.findById(USER)).thenReturn(Optional.of(account("en", "Asia/Kolkata")));
        when(accounts.primaryEmailAddress(USER)).thenReturn(Optional.of("person@example.test"));

        mailer.handle(outbox(), payload());

        ArgumentCaptor<MailSender.MailMessage> sent = ArgumentCaptor.forClass(MailSender.MailMessage.class);
        verify(mail).send(sent.capture());
        MailSender.MailMessage message = sent.getValue();
        assertThat(message.to()).isEqualTo("person@example.test");
        assertThat(message.template()).isEqualTo(DataExportReadyMailer.TEMPLATE);
        assertThat(message.subject()).contains(properties.branding().productName());
        assertThat(message.variables()).containsEntry("settingsUrl",
                properties.branding().webBaseUrl() + "/settings/account");
        assertThat(message.variables().values())
                .as("no object key, request id, signed URL or token may reach a mailbox")
                .noneMatch(value -> value.contains(REQUEST.toString()))
                .noneMatch(value -> value.contains("export.zip"))
                .noneMatch(value -> value.contains("token") || value.contains("X-Amz"));
        assertThat(message.variables().get("availableUntil")).contains("Asia/Kolkata");
    }

    @Test
    @DisplayName("sends nothing, and does not fail, for an account with no email")
    void noAddressIsNotAnError() throws Exception {
        when(accounts.findById(USER)).thenReturn(Optional.of(account("en", null)));
        when(accounts.primaryEmailAddress(USER)).thenReturn(Optional.empty());

        mailer.handle(outbox(), payload());

        verify(mail, never()).send(any());
    }

    @Test
    @DisplayName("reads the expiry whichever way the publisher's mapper wrote it")
    void parsesBothInstantForms() {
        ObjectMapper mapper = new ObjectMapper();
        assertThat(DataExportReadyMailer.instant(mapper.getNodeFactory().textNode(NOW.toString()))).isEqualTo(NOW);
        assertThat(DataExportReadyMailer.instant(mapper.getNodeFactory().numberNode(
                new java.math.BigDecimal("1789740000.500000000"))))
                .isEqualTo(Instant.ofEpochSecond(1789740000L, 500_000_000L));
        assertThat(DataExportReadyMailer.formatExpiry(NOW, "en", "Not/AZone")).endsWith("(Z)");
    }

    // ------------------------------------------------------------------ fixtures

    private static JsonNode payload() throws Exception {
        ObjectMapper mapper = new ObjectMapper().registerModule(new JavaTimeModule())
                .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
        return mapper.readTree(mapper.writeValueAsString(
                DataExportEvents.ExportReady.of(USER, REQUEST, NOW.plusSeconds(7 * 86_400), NOW)));
    }

    private static OutboxEvent outbox() {
        OutboxEvent event = Mockito.mock(OutboxEvent.class);
        when(event.getId()).thenReturn(Uuid7.generate());
        when(event.getEventType()).thenReturn(DataExportEvents.ExportReady.TYPE);
        return event;
    }

    private static AccountDirectory.Account account(String locale, String timezone) {
        return new AccountDirectory.Account(USER, "person", "Person", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, locale, timezone, "ROW", null, false, false);
    }
}
