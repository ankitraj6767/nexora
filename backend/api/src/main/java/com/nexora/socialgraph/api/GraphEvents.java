package com.nexora.socialgraph.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Social-graph events, grouped in one file because they share a shape and a single consumer.
 *
 * <p>Tiny records in separate files would be files nobody reads. They are nested rather than merged into one
 * event with a {@code kind} field, because a consumer switching on a kind is a consumer that silently ignores
 * a kind it does not know — whereas a new type simply has no handler and is marked published.
 *
 * <h2>The destructive events were missing, and that was the gap</h2>
 * This file held only the three <em>creation</em> events. Every edge this module destroys —
 * {@link UserBlocked}, {@link FollowRemoved}, {@link FriendshipRemoved} — happened silently, so no other
 * module could react to it. The consequence was not a disclosure, because reads are filtered at hydration
 * time, but derived surfaces kept rows for relationships that no longer existed:
 * {@code TimelineEntryRepository.deleteByViewerAndAuthor} even carried the comment "The block path" while
 * having no caller from any block path.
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

    /**
     * An account blocked another. The widest fan-out in the system, by design.
     *
     * <h2>Why the payload names both parties rather than one</h2>
     * Because every consumer has to act <b>symmetrically</b>. {@code PRIVACY_MODEL.md} §4.1 requires that A
     * sees nothing of B <em>and</em> B sees nothing of A, on feed, search, notifications, recommendations and
     * presence. A consumer given only the blocker would have to query the block table to discover the other
     * half, which puts a read of {@code socialgraph}'s own table in every other module — exactly the ownership
     * violation the event exists to avoid.
     *
     * <h2>What this event does not carry, and must not</h2>
     * No reason, no report reference, no free text. A block is silent ({@code PRIVACY_MODEL.md} §4: "B is
     * never told a block exists"), and a payload that travelled to a consumer able to surface it would be the
     * one way the silence breaks. The pair and the timestamp are the whole fact.
     *
     * @param blockerId the account that applied the block. Also the {@code actorId}
     * @param blockedId the account blocked. Never notified, by anything, ever
     */
    public record UserBlocked(
            UUID eventId,
            UUID blockerId,
            UUID blockedId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.UserBlocked";

        @Override
        public String eventType() {
            return TYPE;
        }

        /**
         * The blocker.
         *
         * <p>A block is a fact about a pair and has no single aggregate, so this is a choice rather than a
         * derivation. The blocker is the right one: it is the account whose safety state changed, and it makes
         * the outbox's per-aggregate ordering group a user's blocks together — which matters when somebody
         * being harassed blocks twenty accounts in a minute.
         */
        @Override
        public UUID aggregateId() {
            return blockerId;
        }

        @Override
        public String aggregateType() {
            return "block";
        }

        @Override
        public UUID actorId() {
            return blockerId;
        }
    }

    /**
     * A block was lifted.
     *
     * <p>Consumers must <b>not</b> treat this as an instruction to restore anything. The edges the block
     * destroyed stay destroyed ({@code RelationshipWriteService.unblock} is explicit about why: re-establishing
     * a follow silently would reconnect people who may not want it, and there is no honest way to ask in a
     * toast). What this event is for is the opposite direction — invalidating caches and negative filters that
     * were populated while the block existed, so the two accounts become mutually visible again promptly
     * rather than whenever a TTL happens to lapse.
     */
    public record UserUnblocked(
            UUID eventId,
            UUID blockerId,
            UUID blockedId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.UserUnblocked";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return blockerId;
        }

        @Override
        public String aggregateType() {
            return "block";
        }

        @Override
        public UUID actorId() {
            return blockerId;
        }
    }

    /**
     * A follow edge was destroyed.
     *
     * <p>Raised by an explicit unfollow and by the block cascade. {@code cascaded} tells them apart, and the
     * distinction is load-bearing for consumers: an unfollow is a preference change, whereas a cascaded
     * removal is part of a safety action whose other halves are arriving in the same drain batch.
     *
     * <p>Consumers should not use this to notify anybody. Nexora does not tell an account it was unfollowed,
     * and {@code PRIVACY_MODEL.md} §4.1 requires that a block-driven removal in particular is invisible.
     *
     * @param pendingApproval true when the destroyed edge had never been approved, so it granted nothing. A
     *                        consumer purging a timeline can skip the work entirely in that case
     * @param cascaded        true when this came from a block rather than from a deliberate unfollow
     */
    public record FollowRemoved(
            UUID eventId,
            UUID followerId,
            UUID followeeId,
            boolean pendingApproval,
            boolean cascaded,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FollowRemoved";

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

    /**
     * A friendship was dissolved.
     *
     * <p>Symmetric, so the two ids are named by role in the action rather than by position in the pair: the
     * friendship row itself is stored canonically (low/high uuid) and neither of those is meaningful to a
     * consumer.
     *
     * @param cascaded true when a block dissolved it rather than a deliberate removal
     */
    public record FriendshipRemoved(
            UUID eventId,
            UUID removedBy,
            UUID formerFriendId,
            boolean cascaded,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FriendshipRemoved";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return removedBy;
        }

        @Override
        public String aggregateType() {
            return "friendship";
        }

        @Override
        public UUID actorId() {
            return removedBy;
        }
    }

    // ------------------------------------------------------------------ added with the V1053-V1054 release
    //
    // Schema version 1 (DomainEvent's default), ids and timestamps only. None of these has a consumer yet; each is
    // published so the catalogued fact exists in the outbox for the consumer that needs it, rather than being
    // re-derived from socialgraph's tables by a module that must not read them.

    /**
     * A pending follow request was approved and the edge became {@code ACTIVE}.
     *
     * <p>The catalogue's {@code FollowRequested} is {@link FollowCreated} with {@code pending = true}; this is the
     * other half, which had no event at all — so an approval made somebody a follower without any consumer (a
     * feed backfill, a recommendation) hearing of it.
     */
    public record FollowRequestApproved(
            UUID eventId,
            UUID followId,
            UUID followerId,
            UUID followeeId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FollowRequestApproved";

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

        /** The followee approved it. */
        @Override
        public UUID actorId() {
            return followeeId;
        }
    }

    /** A friend request was declined. The requester is never told; no consumer may tell them. */
    public record FriendRequestDeclined(
            UUID eventId,
            UUID requestId,
            UUID requesterId,
            UUID addresseeId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FriendRequestDeclined";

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
            return addresseeId;
        }
    }

    /** A friend request was withdrawn by the requester. */
    public record FriendRequestCancelled(
            UUID eventId,
            UUID requestId,
            UUID requesterId,
            UUID addresseeId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.FriendRequestCancelled";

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

    /** Somebody was added to an owner's close-friends list. */
    public record CloseFriendAdded(
            UUID eventId,
            UUID ownerId,
            UUID targetId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.CloseFriendAdded";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return ownerId;
        }

        @Override
        public String aggregateType() {
            return "close-friend";
        }

        @Override
        public UUID actorId() {
            return ownerId;
        }
    }

    /** Somebody was removed from an owner's close-friends list (by the owner; unfriend and block cascade do not raise this). */
    public record CloseFriendRemoved(
            UUID eventId,
            UUID ownerId,
            UUID targetId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.CloseFriendRemoved";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return ownerId;
        }

        @Override
        public String aggregateType() {
            return "close-friend";
        }

        @Override
        public UUID actorId() {
            return ownerId;
        }
    }

    /**
     * An account was muted. Account mutes only: a keyword mute carries user-authored text and publishes nothing.
     * The muted account is never told.
     */
    public record UserMuted(
            UUID eventId,
            UUID muterId,
            UUID mutedId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.UserMuted";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return muterId;
        }

        @Override
        public String aggregateType() {
            return "mute";
        }

        @Override
        public UUID actorId() {
            return muterId;
        }
    }

    public record UserUnmuted(
            UUID eventId,
            UUID muterId,
            UUID mutedId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.UserUnmuted";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return muterId;
        }

        @Override
        public String aggregateType() {
            return "mute";
        }

        @Override
        public UUID actorId() {
            return muterId;
        }
    }

    /**
     * An account restricted another.
     *
     * <p>Invisible by design, like a block. A consumer may change what the <b>owner</b> is shown or told; nothing may
     * change anything the restricted account can observe in a way that would let them infer it.
     */
    public record UserRestricted(
            UUID eventId,
            UUID ownerId,
            UUID targetId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.UserRestricted";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return ownerId;
        }

        @Override
        public String aggregateType() {
            return "restrict";
        }

        @Override
        public UUID actorId() {
            return ownerId;
        }
    }

    public record UserUnrestricted(
            UUID eventId,
            UUID ownerId,
            UUID targetId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "socialgraph.UserUnrestricted";

        @Override
        public String eventType() {
            return TYPE;
        }

        @Override
        public UUID aggregateId() {
            return ownerId;
        }

        @Override
        public String aggregateType() {
            return "restrict";
        }

        @Override
        public UUID actorId() {
            return ownerId;
        }
    }
}
