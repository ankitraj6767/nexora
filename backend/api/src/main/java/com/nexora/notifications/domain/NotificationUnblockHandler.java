package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * The consumer of {@code socialgraph.UserUnblocked}: lifts the one piece of notification suppression a block leaves
 * behind, and deliberately restores nothing.
 *
 * <h2>What an unblock does, decided</h2>
 * <ul>
 *   <li><b>Edges are not recreated.</b> The follows, friendship and close-friend grants the block destroyed stay
 *       destroyed ({@code RelationshipWriteService.unblock}); so do the counters those edges carried. Nothing here or
 *       anywhere consumes this event to put them back.</li>
 *   <li><b>Purged notifications are not restored.</b> {@link NotificationPurgeHandler} deleted them; replaying a
 *       tray from before the block would re-deliver what the person had explicitly stopped.</li>
 *   <li><b>Suppression is lifted.</b> The only notification state that outlives a block is an open group whose
 *       fronting row the purge deleted. Such a group keeps absorbing every later actor on the same target into a
 *       row that does not exist, so after the unblock the pair — and everybody else reacting to that post — would
 *       still be silent. Closing it here is what makes notifications between the two flow again immediately rather
 *       than "whenever the recipient next marks everything read". The purge now closes these itself; this handler
 *       also heals groups orphaned by blocks made before that fix. Every other gate ({@code blockedEitherWay}, the
 *       tray's read-time filter) is live, so there is no other cache to invalidate.</li>
 *   <li><b>Elsewhere</b>, the intended consumers are outside this module: {@code recommendations} excludes blocked
 *       candidates at generation and re-filters at read, so a formerly blocked account becomes eligible again when
 *       its cached candidate set expires; search, feed, comments and messaging filter blocks at read time and hold no
 *       block-derived state.</li>
 * </ul>
 *
 * <p>Idempotent: a conditional close. Never notifies either party — an unblock, like a block, is silent.
 */
@Component
public class NotificationUnblockHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(NotificationUnblockHandler.class);

    private final NotificationGroupStore groups;
    private final Clock clock;

    public NotificationUnblockHandler(NotificationGroupStore groups, Clock clock) {
        this.groups = groups;
        this.clock = clock;
    }

    @Override
    public Set<String> handles() {
        return Set.of(GraphEvents.UserUnblocked.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID blockerId = uuid(payload, "blockerId");
        UUID blockedId = uuid(payload, "blockedId");
        if (blockerId == null || blockedId == null) {
            log.warn("Skipping unblock handling for event {}: incomplete pair in the payload", event.getId());
            return;
        }
        int closed = groups.closeOrphanedOpen(List.of(blockerId, blockedId), clock.instant());
        if (closed > 0) {
            log.info("Closed {} orphaned notification group(s) after an unblock", closed);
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
