package com.nexora.events.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The domain events {@code events} publishes.
 *
 * <p>No event carries a title, a description or a join link. Outbox rows are durable, are copied into logs and
 * dead-letter tables, and outlive the row they describe — a join link captured here would survive the event being
 * cancelled and would be readable by anybody with log access. A consumer that needs current state loads it through
 * {@link EventAccess}, which re-reads and re-authorizes.
 */
public final class EventEvents {

    private EventEvents() {
    }

    /**
     * Somebody was invited to an event.
     *
     * <p>The invitee is the notification audience and the inviter is the actor, so the two are inverted relative
     * to most events here — the same shape {@code CommunityEvents.MemberInvited} has. Worth stating because a
     * consumer that assumes {@link #actorId()} is the recipient would notify the person who already knows.
     *
     * <p>One event per invitation rather than one carrying a list, deliberately. An invitation is a decision each
     * recipient makes, so the notification must not be groupable — and a batched event would tempt a consumer into
     * collapsing them behind a count, which is how somebody misses the one invitation they cared about.
     */
    public record EventInvited(
            UUID eventId,
            UUID eventRef,
            UUID inviterId,
            UUID inviteeId,
            Instant startsAt,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "events.EventInvited";

        @Override
        public UUID eventId() {
            return eventId;
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return eventRef;
        }

        @Override
        public String aggregateType() {
            return "event";
        }

        @Override
        public UUID actorId() {
            return inviterId;
        }
    }

    /**
     * An event was cancelled.
     *
     * <p>Consumed to tell everybody who said they were going or interested. The recipient list is resolved by this
     * module at publish time rather than by the consumer, for the same reason
     * {@code CommunityEvents.JoinRequested} resolves its moderator list: somebody who withdrew their RSVP between
     * the publish and the drain should not be told the event they are not attending has been cancelled.
     *
     * @param notifyUserIds attendees to tell, bounded by the publisher
     */
    public record EventCancelled(
            UUID eventId,
            UUID eventRef,
            UUID hostId,
            List<UUID> notifyUserIds,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "events.EventCancelled";

        public EventCancelled {
            notifyUserIds = notifyUserIds == null ? List.of() : List.copyOf(notifyUserIds);
        }

        @Override
        public UUID eventId() {
            return eventId;
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return eventRef;
        }

        @Override
        public String aggregateType() {
            return "event";
        }

        @Override
        public UUID actorId() {
            return hostId;
        }
    }

    /**
     * An event's time or place changed materially.
     *
     * <p>Raised only for a change to {@code startsAt}, {@code endsAt}, the venue or the online link — not for an
     * edited description. That distinction is the whole reason the event exists: notifying attendees every time a
     * host fixes a typo is how event notifications get muted, and then the one that moved the start time by three
     * hours is muted too.
     */
    public record EventRescheduled(
            UUID eventId,
            UUID eventRef,
            UUID hostId,
            Instant previousStartsAt,
            Instant startsAt,
            boolean venueChanged,
            List<UUID> notifyUserIds,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "events.EventRescheduled";

        public EventRescheduled {
            notifyUserIds = notifyUserIds == null ? List.of() : List.copyOf(notifyUserIds);
        }

        @Override
        public UUID eventId() {
            return eventId;
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return eventRef;
        }

        @Override
        public String aggregateType() {
            return "event";
        }

        @Override
        public UUID actorId() {
            return hostId;
        }
    }

    /**
     * A reminder came due.
     *
     * <p>Published by {@code EventReminderWorker} rather than written straight to the notification tray, so the
     * reminder goes through the same preference and budget machinery as everything else. A reminder that bypassed
     * preferences would be the one notification a user cannot turn off, which is a category reserved for security
     * and enforcement.
     *
     * @param leadMinutes how far ahead this reminder was set for, so the copy can say "in an hour" rather than
     *                    "soon"
     */
    public record EventReminderDue(
            UUID eventId,
            UUID eventRef,
            UUID userId,
            int leadMinutes,
            Instant startsAt,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "events.EventReminderDue";

        @Override
        public UUID eventId() {
            return eventId;
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return eventRef;
        }

        @Override
        public String aggregateType() {
            return "event";
        }

        /** The recipient. There is no acting account: a clock raised this. */
        @Override
        public UUID actorId() {
            return userId;
        }
    }
}
