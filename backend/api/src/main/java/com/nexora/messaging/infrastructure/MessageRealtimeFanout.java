package com.nexora.messaging.infrastructure;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.messaging.api.MessagingEvents;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Set;
import java.util.UUID;

/**
 * Pushes a sent message onto the realtime bus, so connected clients see it without polling.
 *
 * <h2>Why this hangs off the outbox rather than off the send path</h2>
 * {@code MessageService.send} could publish to the bus directly and shave the drain interval off the latency.
 * It deliberately does not, and the reason is not purity:
 *
 * <ul>
 *   <li><b>A message sent over REST and a message sent over a frame must fan out identically.</b> There is one
 *       write path ({@code SYSTEM_ARCHITECTURE.md} §3, "Writes"), so there should be one fan-out path. Two
 *       publish sites is how the WebSocket path comes to deliver something the REST path does not, months
 *       later, when somebody adds a field to one of them.</li>
 *   <li><b>A publish inside the transaction can announce a message that then rolls back.</b> A publish after
 *       it needs an after-commit hook on a path that already has one durable mechanism for exactly this.</li>
 *   <li><b>The filtering is already done.</b> {@code MessageSent} is published <em>only</em> for immediately
 *       deliverable messages — a first contact into a pending message request never raises it. Announcing from
 *       the send path would mean re-deciding that here, in a consumer, where a future maintainer would not
 *       know to.</li>
 * </ul>
 *
 * <p>The cost is the drain interval, one second by default. Honest statement of what that means: a message
 * appears on the recipient's screen up to a second after the sender's client shows it as sent. That is worse
 * than a direct publish and better than a wrong one, and the sender's own optimistic bubble — the reason
 * {@code clientId} is echoed — means the sender perceives no delay at all.
 *
 * <h2>Idempotent, because the drain is at-least-once</h2>
 * Trivially so: a repeat publishes the same notice on the same channel, and the gateway's response to a notice
 * is to re-read the message and send it. A client that receives one twice reconciles on the message id, which
 * it must do anyway — its own optimistic placeholder arrives by the same route.
 */
@Component
public class MessageRealtimeFanout implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(MessageRealtimeFanout.class);

    private final RealtimeBus bus;

    public MessageRealtimeFanout(RealtimeBus bus) {
        this.bus = bus;
    }

    @Override
    public Set<String> handles() {
        return Set.of(MessagingEvents.MessageSent.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID conversationId = uuid(payload, "conversationId");
        UUID messageId = uuid(payload, "messageId");
        UUID senderId = uuid(payload, "senderId");

        if (conversationId == null || messageId == null) {
            // A payload this handler cannot act on. Returning rather than throwing: the event is not
            // retryable, and DomainEventHandler is explicit that throwing for a permanent failure burns
            // retries and lands the row in the exhausted set.
            log.warn("MessageSent {} has no conversationId/messageId; nothing to fan out", event.getId());
            return;
        }

        // One notice on the conversation channel. Every participant's socket is subscribed to it, including
        // the sender's other devices — which is what makes a message typed on a phone appear on a laptop.
        bus.publish(RealtimeNotice.message(RealtimeChannel.conversation(conversationId), messageId, senderId));
    }

    private static UUID uuid(JsonNode payload, String field) {
        JsonNode node = payload == null ? null : payload.get(field);
        if (node == null || node.isNull() || !node.isTextual()) {
            return null;
        }
        try {
            return UUID.fromString(node.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
