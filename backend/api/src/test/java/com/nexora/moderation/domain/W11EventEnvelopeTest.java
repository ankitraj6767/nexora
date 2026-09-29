package com.nexora.moderation.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.moderation.api.ModerationEvents;
import com.nexora.notifications.api.NotificationEvents;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** Envelope rules for the two W11 events whose privacy properties are the point of their design. */
@DisplayName("ReportCreated and NotificationCreated envelopes")
class W11EventEnvelopeTest {

    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");
    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();

    @Test
    @DisplayName("ReportCreated carries no reporter in the payload or the actor column")
    void reportCreatedIsUnattributed() {
        UUID reportId = UUID.randomUUID();
        ModerationEvents.ReportCreated event = new ModerationEvents.ReportCreated(null, reportId, UUID.randomUUID(),
                "HARASSMENT", "POST", UUID.randomUUID(), true, 3, NOW);

        assertThat(event.eventType()).isEqualTo("moderation.ReportCreated");
        assertThat(event.aggregateId()).isEqualTo(reportId);
        assertThat(event.actorId()).as("the outbox actor_id column must not hold the reporter").isNull();

        JsonNode payload = json.valueToTree(event);
        payload.fieldNames().forEachRemaining(name ->
                assertThat(name.toLowerCase()).doesNotContain("reporter").doesNotContain("detail"));
    }

    @Test
    @DisplayName("NotificationCreated is keyed on the notification and attributes the actor")
    void notificationCreated() {
        UUID notificationId = UUID.randomUUID();
        UUID actor = UUID.randomUUID();
        NotificationEvents.NotificationCreated event = new NotificationEvents.NotificationCreated(null,
                notificationId, UUID.randomUUID(), "COMMENT", actor, "POST", UUID.randomUUID(), NOW);

        assertThat(event.eventType()).isEqualTo("notifications.NotificationCreated");
        assertThat(event.aggregateId()).isEqualTo(notificationId);
        assertThat(event.aggregateType()).isEqualTo("notification");
        assertThat(event.actorId()).isEqualTo(actor);
    }

    @Test
    @DisplayName("EnforcementApplied/Reversed carry the content target additively")
    void enforcementCarriesTarget() {
        UUID target = UUID.randomUUID();
        JsonNode applied = json.valueToTree(new ModerationEvents.EnforcementApplied(null, UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), "CONTENT_REMOVAL", "rule", null, true, true, "POST", target,
                NOW));
        JsonNode reversed = json.valueToTree(new ModerationEvents.EnforcementReversed(null, UUID.randomUUID(),
                UUID.randomUUID(), "CONTENT_REMOVAL", true, "POST", target, NOW));

        assertThat(applied.get("targetType").asText()).isEqualTo("POST");
        assertThat(applied.get("targetId").asText()).isEqualTo(target.toString());
        assertThat(reversed.get("targetId").asText()).isEqualTo(target.toString());
        // The fields the notification consumer already reads are unchanged.
        assertThat(applied.has("subjectUserId")).isTrue();
        assertThat(applied.has("enforcementId")).isTrue();
    }
}
