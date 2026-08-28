package com.nexora.messaging.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The domain events {@code messaging} publishes.
 *
 * <p>Grouped in one container, as {@code socialgraph} does with {@code GraphEvents}, because they are read
 * together: a consumer that cares about one message event almost always cares about the conversation
 * lifecycle too, and six single-record files would spread one contract across six places.
 *
 * <h2>No event carries a message body</h2>
 * Not an oversight and not a size optimisation. {@code EventPayloadPiiTest} fails the build on PII-shaped
 * field names, and a message body is the most sensitive text the platform holds — see
 * {@code PRIVACY_MODEL.md#messaging}. Outbox rows are durable, are copied into logs and dead-letter tables,
 * and outlive the message they describe: a body captured here would survive an unsend, which is precisely
 * the guarantee unsend makes.
 *
 * <p>A consumer that needs content asks {@link MessageAccess} for it, which re-reads through the membership
 * check at the time of asking. That is what makes "deleted for everyone" actually mean deleted — a
 * notification rendered after an unsend finds nothing rather than replaying the text.
 */
public final class MessagingEvents {

    private MessagingEvents() {
    }

    /**
     * A message was persisted and is deliverable.
     *
     * <p>Published only for messages that are <b>immediately deliverable</b>. A first message into a pending
     * {@link MessageRequestState#PENDING} request is stored and does <em>not</em> raise this, because the
     * whole purpose of a message request is that it produces no notification and no badge until the
     * recipient accepts. Raising it and filtering downstream would put the decision in the consumer, where
     * a future consumer would forget it.
     *
     * @param recipientIds every active participant except the sender. Resolved at publish time rather than
     *                     by the consumer, so a member who leaves between the send and the drain does not
     *                     receive a notification for a conversation they are no longer in
     * @param kind         {@code TEXT}, {@code IMAGE}, … so a consumer can say "sent a photo" without
     *                     reading the body it is not given
     */
    public record MessageSent(
            UUID eventId,
            UUID messageId,
            UUID conversationId,
            UUID senderId,
            List<UUID> recipientIds,
            String kind,
            boolean group,
            UUID replyToMessageId,
            Instant sentAt,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "messaging.MessageSent";

        public MessageSent {
            recipientIds = recipientIds == null ? List.of() : List.copyOf(recipientIds);
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return messageId;
        }

        @Override
        public String aggregateType() {
            return "message";
        }

        @Override
        public UUID actorId() {
            return senderId;
        }
    }

    /**
     * A conversation was created.
     *
     * <p>Carries no title even for a group. A title is user-supplied text that can be edited and reported,
     * so it belongs behind {@link MessageAccess} for the same reason a body does.
     */
    public record ConversationCreated(
            UUID eventId,
            UUID conversationId,
            String type,
            UUID createdBy,
            List<UUID> participantIds,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "messaging.ConversationCreated";

        public ConversationCreated {
            participantIds = participantIds == null ? List.of() : List.copyOf(participantIds);
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return conversationId;
        }

        @Override
        public String aggregateType() {
            return "conversation";
        }

        @Override
        public UUID actorId() {
            return createdBy;
        }
    }

    /**
     * A pending message request was accepted.
     *
     * <p>The event that releases the backlog: everything the requester sent while pending becomes
     * deliverable at once, which is why this exists separately rather than being inferred from the next
     * {@link MessageSent}. Consumers should produce <b>one</b> notification for the acceptance, not one per
     * backlogged message — {@code backloggedCount} is here so they can say "3 messages" without reading them.
     */
    public record MessageRequestAccepted(
            UUID eventId,
            UUID requestId,
            UUID conversationId,
            UUID requesterId,
            UUID recipientId,
            int backloggedCount,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "messaging.MessageRequestAccepted";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return requestId;
        }

        @Override
        public String aggregateType() {
            return "message_request";
        }

        /**
         * The <b>recipient</b> is the actor: accepting is their decision.
         *
         * <p>Worth stating because the notification goes to the requester, so actor and audience are
         * inverted relative to {@link MessageSent}.
         */
        @Override
        public UUID actorId() {
            return recipientId;
        }
    }

    /**
     * A participant left or was removed from a group.
     *
     * <p>Consumed by nothing today. Published because the alternative — reconstructing membership history
     * from the {@code left_at} column later — is not possible for a member who was removed and re-added.
     */
    public record ParticipantLeft(
            UUID eventId,
            UUID conversationId,
            UUID userId,
            UUID removedBy,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "messaging.ParticipantLeft";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return conversationId;
        }

        @Override
        public String aggregateType() {
            return "conversation";
        }

        /** Whoever performed the removal, which for a voluntary leave is the member themselves. */
        @Override
        public UUID actorId() {
            return removedBy == null ? userId : removedBy;
        }
    }
}
