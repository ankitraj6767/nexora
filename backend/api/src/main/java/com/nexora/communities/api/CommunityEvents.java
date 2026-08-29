package com.nexora.communities.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * The domain events {@code communities} publishes.
 *
 * <p>Grouped in one container, as {@code messaging} does with {@code MessagingEvents}, because they are read
 * together: a consumer interested in a join is almost always interested in the leave too.
 *
 * <h2>No event carries community or member text</h2>
 * No name, no description, no join-request message, no ban reason. Outbox rows are durable, are copied into
 * logs and dead-letter tables, and outlive the row they describe — a ban reason captured here would survive
 * the ban being lifted, and a join-request message is text one person wrote about themselves to a small
 * group. {@code EventPayloadPiiTest} fails the build on PII-shaped field names; this is the same discipline
 * applied to text that is not strictly PII but is still nobody else's business.
 *
 * <p>A consumer that needs current state loads it through {@link CommunityAccess}, which re-reads and
 * re-authorizes at the time of asking. That is what makes a replayed event safe.
 */
public final class CommunityEvents {

    private CommunityEvents() {
    }

    /**
     * A community came into existence.
     *
     * <p>Carries {@code visibility} because a consumer's first decision is almost always whether the thing is
     * publicly discoverable — a search indexer must not index a {@code PRIVATE} community, and making it
     * re-read to find that out would mean every indexer has one chance to forget.
     */
    public record CommunityCreated(
            UUID eventId,
            UUID communityId,
            UUID ownerId,
            String visibility,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "communities.CommunityCreated";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return communityId;
        }

        @Override
        public String aggregateType() {
            return "community";
        }

        @Override
        public UUID actorId() {
            return ownerId;
        }
    }

    /**
     * Somebody became an active member.
     *
     * <p>Raised for every route into membership — an open join, an approved request, an accepted invite — so a
     * consumer does not have to know which of the three happened to keep a count or a recommendation model
     * correct. {@code via} distinguishes them for analytics without splitting the event.
     */
    public record MemberJoined(
            UUID eventId,
            UUID communityId,
            UUID userId,
            String via,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "communities.MemberJoined";

        /** How the membership was obtained. */
        public enum Via {
            /** Joined an open community directly. */
            OPEN,
            /** A join request was approved by a moderator. */
            REQUEST_APPROVED,
            /** An invitation was accepted. */
            INVITE_ACCEPTED,
            /** The creator of the community. */
            FOUNDED
        }

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return communityId;
        }

        @Override
        public String aggregateType() {
            return "community";
        }

        @Override
        public UUID actorId() {
            return userId;
        }
    }

    /**
     * Somebody stopped being an active member.
     *
     * <p>One event for leaving, being removed and being banned, distinguished by {@code removedBy} being null
     * or not. A consumer purging a community feed from somebody's timeline has to do the same work either
     * way, and three events would mean three chances to handle only two of them.
     */
    public record MemberLeft(
            UUID eventId,
            UUID communityId,
            UUID userId,
            UUID removedBy,
            boolean banned,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "communities.MemberLeft";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return communityId;
        }

        @Override
        public String aggregateType() {
            return "community";
        }

        /** Whoever performed the removal; for a voluntary leave that is the member themselves. */
        @Override
        public UUID actorId() {
            return removedBy == null ? userId : removedBy;
        }
    }

    /**
     * Somebody asked to join a community that requires approval.
     *
     * <p>Consumed to notify the community's moderators. Carries no message text — a moderator reads that from the
     * queue, through the authorization check, rather than receiving it in a payload that outlives the request.
     *
     * @param moderatorIds who to tell, resolved at publish time rather than by the consumer. Same decision as
     *                     {@code MessagingEvents.MessageSent#recipientIds} and for the same reason: a moderator
     *                     demoted between the publish and the drain should not be asked to decide a request they
     *                     no longer have the authority to decide. Bounded by the publisher, because a community
     *                     with a hundred moderators must not turn one join request into a hundred writes inside
     *                     one drain pass
     */
    public record JoinRequested(
            UUID eventId,
            UUID communityId,
            UUID requestId,
            UUID userId,
            java.util.List<UUID> moderatorIds,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "communities.JoinRequested";

        public JoinRequested {
            moderatorIds = moderatorIds == null ? java.util.List.of() : java.util.List.copyOf(moderatorIds);
        }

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
            return "community_join_request";
        }

        @Override
        public UUID actorId() {
            return userId;
        }
    }

    /**
     * Somebody was invited to a community.
     *
     * <p>The invitee is the notification audience and the inviter is the actor, so the two are inverted
     * relative to most events here. Worth stating because a consumer that assumes {@link #actorId()} is the
     * recipient would notify the wrong person — and that person is the one who already knows.
     */
    public record MemberInvited(
            UUID eventId,
            UUID communityId,
            UUID inviteId,
            UUID inviterId,
            UUID inviteeId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "communities.MemberInvited";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return inviteId;
        }

        @Override
        public String aggregateType() {
            return "community_invite";
        }

        @Override
        public UUID actorId() {
            return inviterId;
        }
    }
}
