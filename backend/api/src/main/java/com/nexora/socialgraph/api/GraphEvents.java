package com.nexora.socialgraph.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Social-graph events, grouped in one file because they share a shape and a single consumer.
 *
 * <p>Three tiny records in three files would be three files nobody reads. They are nested rather than merged
 * into one event with a {@code kind} field, because a consumer switching on a kind is a consumer that silently
 * ignores a kind it does not know — whereas a new type simply has no handler and is marked published.
 */
public final class GraphEvents {

    private GraphEvents() {
    }

    /**
     * A follow edge was created.
     *
     * @param pending true when the followee requires approval, so the edge is not yet active. The notification
     *                differs: {@code FOLLOW_REQUEST} needs a decision, {@code FOLLOW} is information
     */
    public record FollowCreated(
            UUID eventId,
            UUID followerId,
            UUID followeeId,
            boolean pending,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FollowCreated";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return followeeId;
        }

        @Override
        public String aggregateType() {
            return "follow";
        }

        @Override
        public UUID actorId() {
            return followerId;
        }
    }

    /** A friend request was sent. The addressee is notified; the requester already knows. */
    public record FriendRequestCreated(
            UUID eventId,
            UUID requestId,
            UUID requesterId,
            UUID addresseeId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FriendRequestCreated";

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
            return "friend-request";
        }

        @Override
        public UUID actorId() {
            return requesterId;
        }
    }

    /**
     * A friendship was formed.
     *
     * <p>Notifies the <b>requester</b>, not the accepter. The accepter performed the action and needs no
     * telling; the requester has been waiting and is the one for whom this is news.
     */
    public record FriendshipCreated(
            UUID eventId,
            UUID requesterId,
            UUID accepterId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FriendshipCreated";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return requesterId;
        }

        @Override
        public String aggregateType() {
            return "friendship";
        }

        @Override
        public UUID actorId() {
            return accepterId;
        }
    }
}
