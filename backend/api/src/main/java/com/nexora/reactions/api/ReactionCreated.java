package com.nexora.reactions.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Somebody reacted to something.
 *
 * <p>Raised only when a reaction is <b>added or changed</b>, never when one is removed. There is no
 * "X un-reacted to your post" notification, and there should not be — it delivers a small social injury for no
 * information, and it would double the volume of the noisiest category on the platform.
 *
 * <h2>Grouped downstream, not here</h2>
 * A popular post gets thousands of these. Collapsing them is {@code notifications}' job, via
 * {@code notifications_group}, because the grouping depends on what the recipient has already read — which is
 * not knowable at the point the reaction happens.
 *
 * @param targetType   {@code POST} or {@code COMMENT}
 * @param targetId     what was reacted to
 * @param targetOwnerId who is notified
 * @param actorId      who reacted
 * @param reactionType the type name, for rendering. A row in {@code reactions_type}, not an enum, so a new
 *                     reaction type is not a deploy
 */
public record ReactionCreated(
        UUID eventId,
        String targetType,
        UUID targetId,
        UUID targetOwnerId,
        UUID actorId,
        String reactionType,
        Instant occurredAt
) implements DomainEvent {

    public static final String TYPE = "reactions.ReactionCreated";

    @Override
    public String eventType() {
        return TYPE;
    }

    @Override
    public UUID aggregateId() {
        return targetId;
    }

    @Override
    public String aggregateType() {
        return "reaction";
    }
}
