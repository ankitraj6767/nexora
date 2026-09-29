package com.nexora.messaging.infrastructure;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.socialgraph.api.GraphEvents;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Tells the realtime gateway to drop the presence subscriptions a new block has made stale.
 *
 * <h2>What this closes</h2>
 * {@code ChannelSubscriptionGuard.permitsPresence} refuses a {@code presence:{X}} subscription for a blocked pair,
 * because {@code PrivacyLevel.satisfiedBy} returns false for any blocked relationship. That gate runs only at
 * subscribe time. A socket that subscribed to the other party's presence <em>before</em> the block kept receiving
 * their online/offline transitions until it reconnected — the one realtime surface where a block did not take
 * effect immediately.
 *
 * <h2>How</h2>
 * One {@link #NOTICE_TYPE} notice on each party's presence channel, carrying the pair. The gateway handles the type
 * before its generic forward: it removes the <em>other party's</em> connections from that channel and forwards the
 * notice to nobody ({@code RealtimeSubscriber}). The drop is silent, like the gateway's stale-membership drop — an
 * {@code UNSUBBED} frame nobody asked for would announce the block to the person blocked.
 *
 * <p>Idempotent: a repeat finds nothing left to drop. Best effort by construction ({@link RealtimeBus} never throws),
 * which is acceptable because nothing here is the privacy control — the subscribe-time gate is, and a lost notice
 * costs at most the remainder of that socket's life.
 */
@Component
public class BlockRealtimeFanout implements DomainEventHandler {

    /** The control notice the gateway intercepts. Never forwarded to a client. */
    public static final String NOTICE_TYPE = "BLOCK_DROP";

    private static final Logger log = LoggerFactory.getLogger(BlockRealtimeFanout.class);

    private final RealtimeBus bus;

    public BlockRealtimeFanout(RealtimeBus bus) {
        this.bus = bus;
    }

    @Override
    public Set<String> handles() {
        return Set.of(GraphEvents.UserBlocked.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID blockerId = uuid(payload, "blockerId");
        UUID blockedId = uuid(payload, "blockedId");
        if (blockerId == null || blockedId == null || blockerId.equals(blockedId)) {
            log.warn("Skipping realtime presence drop for event {}: incomplete pair in the payload", event.getId());
            return;
        }
        Map<String, Object> pair = Map.of("a", blockerId.toString(), "b", blockedId.toString());
        bus.publish(RealtimeNotice.of(NOTICE_TYPE, RealtimeChannel.presence(blockerId), blockerId, pair));
        bus.publish(RealtimeNotice.of(NOTICE_TYPE, RealtimeChannel.presence(blockedId), blockerId, pair));
    }

    private static UUID uuid(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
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
