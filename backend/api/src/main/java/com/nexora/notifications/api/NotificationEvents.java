package com.nexora.notifications.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Events owned by {@code notifications}. Schema version 1, ids and enums only.
 */
public final class NotificationEvents {

    private NotificationEvents() {
    }

    /**
     * A notification row was written for a recipient.
     *
     * <h2>This is not how the badge moves</h2>
     * The recipient's connected clients are already nudged by {@code NotificationService.announce}, an after-commit
     * realtime bus notice on {@code user:{recipientId}}. That stays the only realtime path: a consumer of this event
     * must <b>not</b> publish a second notice, or every notification would ring twice. The event exists for the
     * durable consumers the catalogue designs (delivery analytics, digest batching) that must not depend on a
     * best-effort bus notice arriving.
     *
     * <p>Published in the same {@code REQUIRES_NEW} transaction as the row, so a notification that rolls back has
     * no event. Suppressed notifications (preferences, budgets, restrict, keyword mutes) write no row and publish
     * nothing — the event never reveals that something <em>would</em> have notified.
     *
     * <p>No copy, no rendered text, no target body: the category and target reference are all a consumer gets, and
     * it reloads anything else through the owning module.
     *
     * @param category   the {@link NotificationCategory} name
     * @param actorId    who caused it; null for a system notification (security alert, enforcement notice)
     * @param targetType the target's type ({@code POST}, {@code COMMENT}, …), or null
     * @param targetId   the target's id, or null
     */
    public record NotificationCreated(
            UUID eventId,
            UUID notificationId,
            UUID recipientId,
            String category,
            UUID actorId,
            String targetType,
            UUID targetId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "notifications.NotificationCreated";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return notificationId;
        }

        @Override
        public String aggregateType() {
            return "notification";
        }

        @Override
        public UUID actorId() {
            return actorId;
        }
    }
}
