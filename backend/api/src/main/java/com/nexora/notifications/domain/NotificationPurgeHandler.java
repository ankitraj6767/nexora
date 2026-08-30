package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Clears the notification trays of a pair when one blocks the other.
 *
 * <h2>What was promised and what existed</h2>
 * {@code PRIVACY_MODEL.md} §4.1, Notifications row: "A receives no notification originating from B, ever" and
 * B "receives no notification originating from A". Two things were true before this class: the tray filters
 * blocked actors when it renders, so nothing leaked — and nothing deleted the rows, because
 * {@code NotificationRepository} had no delete method at all.
 *
 * <p>The user-visible consequence was specific and bad. The unread badge counts rows; the tray filters them.
 * So after blocking somebody who had reacted to twenty of your posts, the badge said twenty and the tray was
 * empty, permanently, with no way to clear it. Somebody who has just taken a safety action is precisely the
 * person who should not then be told, indefinitely, that they have unread notifications they cannot see.
 *
 * <h2>Symmetric, in one statement</h2>
 * {@link NotificationRepository#deleteBetween} handles both directions at once. See its javadoc for why that
 * is one method rather than two calls.
 *
 * <h2>Why an unblock does not restore them</h2>
 * There is nothing to restore — the rows are gone, deliberately. Restoring a tray of notifications from before
 * a block would mean unblocking replays whatever the other account did during it, which is both a strange
 * experience and a way to re-deliver something the user had explicitly stopped. {@code UserUnblocked} is
 * therefore not handled here.
 *
 * <h2>Idempotent by construction</h2>
 * A delete. A redelivered event matches nothing.
 */
@Component
public class NotificationPurgeHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(NotificationPurgeHandler.class);

    private final NotificationRepository notifications;

    public NotificationPurgeHandler(NotificationRepository notifications) {
        this.notifications = notifications;
    }

    @Override
    public Set<String> handles() {
        return Set.of(GraphEvents.UserBlocked.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID blockerId = uuid(payload, "blockerId");
        UUID blockedId = uuid(payload, "blockedId");
        if (blockerId == null || blockedId == null) {
            log.warn("Skipping notification purge for event {}: incomplete pair in the payload",
                    event.getId());
            return;
        }

        int removed = notifications.deleteBetween(blockerId, blockedId);
        if (removed > 0) {
            log.info("Purged {} notification(s) between {} and {} after a block",
                    removed, blockerId, blockedId);
        } else {
            log.debug("No notifications to purge between {} and {}", blockerId, blockedId);
        }
    }

    private static UUID uuid(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        try {
            return UUID.fromString(value.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
