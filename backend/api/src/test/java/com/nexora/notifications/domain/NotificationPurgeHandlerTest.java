package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

/**
 * Clearing both trays on a block.
 *
 * <p>The failure this guards is not a leak — the tray filters blocked actors when it renders. It is an unread
 * badge that counts rows the tray will not show, so a user who has just blocked a harasser is left with a
 * permanent unread count and an empty tray.
 */
class NotificationPurgeHandlerTest {

    private static final UUID BLOCKER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID BLOCKED = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final Instant NOW = Instant.parse("2026-08-30T12:00:00Z");

    private final ObjectMapper objectMapper = new ObjectMapper().findAndRegisterModules();
    private final NotificationRepository notifications = Mockito.mock(NotificationRepository.class);
    private final com.nexora.notifications.infrastructure.NotificationGroupStore groups =
            Mockito.mock(com.nexora.notifications.infrastructure.NotificationGroupStore.class);
    private final NotificationPurgeHandler handler = new NotificationPurgeHandler(notifications, groups,
            java.time.Clock.fixed(NOW, java.time.ZoneOffset.UTC));

    @Test
    @DisplayName("consumes only the block event")
    void handlesOnlyBlock() {
        // Deliberately not UserUnblocked. The rows are gone; restoring a tray from before a block would
        // replay whatever the other account did during it.
        assertThat(handler.handles()).containsExactly(GraphEvents.UserBlocked.TYPE);
    }

    @Test
    @DisplayName("purges the pair in one symmetric call")
    void purgesBothDirections() {
        GraphEvents.UserBlocked event = new GraphEvents.UserBlocked(
                UUID.randomUUID(), BLOCKER, BLOCKED, NOW);
        JsonNode payload = objectMapper.valueToTree(event);

        handler.handle(outboxFor(payload), payload);

        // One call, both directions — see NotificationRepository.deleteBetween for why this is not two
        // calls: a consumer that made one and forgot the other would produce exactly the asymmetry the
        // block matrix forbids.
        verify(notifications).deleteBetween(BLOCKER, BLOCKED);
        Mockito.verifyNoMoreInteractions(notifications);
    }

    @Test
    @DisplayName("closes the groups the purged rows fronted, for both parties, after the delete")
    void closesOrphanedGroupsAfterThePurge() {
        GraphEvents.UserBlocked event = new GraphEvents.UserBlocked(UUID.randomUUID(), BLOCKER, BLOCKED, NOW);
        JsonNode payload = objectMapper.valueToTree(event);

        handler.handle(outboxFor(payload), payload);

        // Without this, an open group whose only row was the blocked actor's swallows every later actor on that
        // target: notify() adds to an open group instead of writing a row, so nobody is ever told again.
        var order = Mockito.inOrder(notifications, groups);
        order.verify(notifications).deleteBetween(BLOCKER, BLOCKED);
        order.verify(groups).closeOrphanedOpen(java.util.List.of(BLOCKER, BLOCKED), NOW);
    }

    @Test
    @DisplayName("a payload missing one party does nothing")
    void incompletePayloadIsSkipped() {
        JsonNode payload = objectMapper.createObjectNode().put("blockerId", BLOCKER.toString());

        handler.handle(outboxFor(payload), payload);

        // Not a partial purge. Deleting on one id would either be a no-op or, worse, need a wildcard on the
        // other — which would clear an unrelated tray.
        verify(notifications, never()).deleteBetween(any(), any());
    }

    private OutboxEvent outboxFor(JsonNode payload) {
        return new OutboxEvent(
                UUID.randomUUID(), "block", BLOCKER, GraphEvents.UserBlocked.TYPE, 1,
                payload.toString(), BLOCKER, "test", NOW);
    }
}
