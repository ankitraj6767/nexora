package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

/**
 * {@code UserUnblocked} lifts the suppression a block left in the notification groups, and restores nothing.
 */
@DisplayName("notifications: UserUnblocked consumer")
class NotificationUnblockHandlerTest {

    private static final UUID BLOCKER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID BLOCKED = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final Instant NOW = Instant.parse("2026-09-01T12:00:00Z");

    private final ObjectMapper objectMapper = new ObjectMapper().findAndRegisterModules();
    private final NotificationGroupStore groups = Mockito.mock(NotificationGroupStore.class);
    private final NotificationUnblockHandler handler =
            new NotificationUnblockHandler(groups, Clock.fixed(NOW, ZoneOffset.UTC));

    @Test
    @DisplayName("consumes only UserUnblocked")
    void handles() {
        assertThat(handler.handles()).containsExactly(GraphEvents.UserUnblocked.TYPE);
    }

    @Test
    @DisplayName("closes both parties' orphaned open groups, and does nothing else — no row is restored")
    void closesOrphans() {
        JsonNode payload = objectMapper.valueToTree(
                new GraphEvents.UserUnblocked(UUID.randomUUID(), BLOCKER, BLOCKED, NOW));
        handler.handle(outbox(payload), payload);
        handler.handle(outbox(payload), payload);

        // Twice, because delivery is at-least-once: the close is conditional, so the second is a no-op.
        verify(groups, Mockito.times(2)).closeOrphanedOpen(List.of(BLOCKER, BLOCKED), NOW);
        verifyNoMoreInteractions(groups);
    }

    @Test
    @DisplayName("a payload missing one party does nothing")
    void incomplete() {
        JsonNode payload = objectMapper.createObjectNode().put("blockerId", BLOCKER.toString());
        handler.handle(outbox(payload), payload);
        verify(groups, never()).closeOrphanedOpen(any(), any());
    }

    private OutboxEvent outbox(JsonNode payload) {
        return new OutboxEvent(UUID.randomUUID(), "block", BLOCKER, GraphEvents.UserUnblocked.TYPE, 1,
                payload.toString(), BLOCKER, "test", NOW);
    }
}
