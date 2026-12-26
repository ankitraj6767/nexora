package com.nexora.socialgraph.api;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The {@code socialgraph} module's read surface.
 *
 * <p>Every module that needs to know how two accounts are related asks here. Nothing outside
 * {@code socialgraph} queries {@code socialgraph_*} tables directly, which is what keeps the
 * bidirectional-block rule in one place instead of being re-derived (and eventually got wrong) at each
 * call site.
 */
public interface SocialGraph {

    /**
     * Resolves one pair.
     *
     * <p>Use this for a single-object read. For anything that renders a list, use
     * {@link #relationships} — calling this in a loop is the N+1 the batch loader exists to prevent, and
     * {@code QueryCountAssertion} will fail the build over it.
     */
    Relationship relationship(UUID viewerId, UUID targetId);

    /**
     * Resolves a whole page in a fixed number of queries.
     *
     * <p>Six queries — blocks, follows out, follows in, friendships, close-friend grants, restricts —
     * whatever the page size. Every id in {@code targetIds} appears in the result; ids with no
     * relationship map to {@link Relationship#none}, never to a missing key, so a caller cannot
     * accidentally treat "absent" as "permitted".
     */
    Map<UUID, Relationship> relationships(UUID viewerId, Collection<UUID> targetIds);

    /**
     * Authoritative state of this viewer's <em>own outgoing</em> follow edge, for the single
     * relationship receipt. A pending edge grants no access and is not part of batch visibility.
     * Incoming requests and declined/never-requested distinctions are deliberately absent.
     */
    OutgoingFollowState outgoingFollowState(UUID viewerId, UUID targetId);

    enum OutgoingFollowState { NONE, PENDING, ACTIVE, BLOCKED }

    /**
     * The viewer's own pending outgoing targets among a bounded candidate page. Distribution only:
     * not a visibility grant, and never includes incoming, inactive or blocked edges.
     */
    Set<UUID> outgoingPendingFolloweeIdsAmong(UUID viewerId, Collection<UUID> candidateIds);

    /**
     * The viewer's own currently pending outgoing friend-request ID for cancel. Never returns an
     * incoming or terminal request. A blocked pair has the same not-found outcome as the profile gate.
     */
    Optional<UUID> outgoingPendingFriendRequest(UUID viewerId, UUID targetId);


    /** True when either account has blocked the other. The cheapest possible gate. */
    boolean blockedEitherWay(UUID a, UUID b);

    /**
     * The subset of {@code candidateIds} that has a block in either direction with {@code viewerId}.
     *
     * <p>Used to strip a candidate set before ranking, so blocked authors never reach the scorer.
     */
    Set<UUID> blockedAmong(UUID viewerId, Collection<UUID> candidateIds);

    /**
     * Bounded, authoritative bidirectional block snapshot for internal aggregate privacy gates.
     * Not a user-visible listing: the reverse direction must never reveal who blocked the caller.
     * Incomplete means an exact aggregate cannot safely be computed from this result.
     */
    BlockSnapshot blockSnapshot(UUID ownerId);

    record BlockSnapshot(Set<UUID> accountIds, boolean complete) {
        public BlockSnapshot {
            accountIds = Set.copyOf(accountIds);
            if (!complete && !accountIds.isEmpty()) {
                throw new IllegalArgumentException("Incomplete block sets cannot be used as filters");
            }
        }
    }

    /**
     * The subset of {@code candidateIds} that {@code blockerId} has blocked — one direction only.
     *
     * <p>For the one surface where the direction is the behaviour rather than a detail: a shared group
     * conversation, where {@code PRIVACY_MODEL.md} §4.1 collapses the blocked account's messages for the
     * <em>blocker</em> and shows the blocker's messages to the blocked account normally. Everything else must use
     * {@link #blockedAmong}; a one-way answer on an ordinary read would show the blocked party something the block
     * is meant to withhold. Never exposed to the blocked side: it would enumerate who blocked them.
     */
    Set<UUID> blockedByAmong(UUID blockerId, Collection<UUID> candidateIds);

    /** Follower and following counts, from the denormalised counter table. */
    Counts counts(UUID userId);

    /**
     * Whether {@code ownerId} restricts {@code targetId}.
     *
     * <p>For enforcement only — holding a comment, routing a message to requests, withholding a receipt. Never
     * surface the answer to {@code targetId}, directly or by a difference they could observe: restriction is
     * invisible by design.
     */
    boolean restricts(UUID ownerId, UUID targetId);

    /** The subset of {@code ownerIds} that restrict {@code viewerId}. One query. Same rule as {@link #restricts}. */
    Set<UUID> restrictingAmong(UUID viewerId, Collection<UUID> ownerIds);

    /**
     * The subset of {@code targetIds} that {@code ownerId} has restricted — the owner's own restrictions, read for
     * the owner. One query. For surfaces that act for the owner (recommended posts never suggest somebody the
     * viewer restricted); never an answer shown to a target, for the reason {@link #restricts} gives.
     */
    Set<UUID> restrictedByOwnerAmong(UUID ownerId, Collection<UUID> targetIds);

    /**
     * Accounts with an <b>active</b> follow edge to this one, for fan-out.
     *
     * <p>Pending edges are excluded. A pending follow grants nothing, and materialising a post into the
     * timeline of somebody whose request has not been approved would hand out exactly the visibility that
     * approval exists to withhold.
     *
     * <p>Bounded by {@code limit} and paged by {@code afterFollowerId}, because the whole point of the
     * fan-out threshold is that this is never called for an account with millions of followers — but the
     * method still must not be able to load an unbounded list if the threshold is misconfigured.
     *
     * @param afterFollowerId exclusive keyset cursor; {@code null} for the first page
     */
    List<UUID> activeFollowerIds(UUID userId, UUID afterFollowerId, int limit);

    /**
     * Accounts this one actively follows, for the read half of the hybrid fan-out.
     *
     * <p>Ordered by follower count descending, so a viewer's most-followed followees come first. That
     * ordering is what makes a capped pull list sensible: if the cap has to drop somebody, dropping the
     * small account whose posts were materialised anyway costs nothing, while dropping the large account
     * would silently remove it from the feed entirely.
     */
    List<UUID> activeFolloweeIdsByReach(UUID userId, int limit);

    /** Friend ids, for the friends feed. Bounded. */
    List<UUID> friendIds(UUID userId, int limit);

    /**
     * Number of the viewer's friends who are also friends of the target.
     *
     * <p>Capped internally, because the honest product answer is "12 mutual friends", never an exact
     * number in the thousands — and an uncapped count on a large graph is a slow query on a read path.
     */
    int mutualFriendCount(UUID viewerId, UUID targetId);

    /**
     * The pending friend requests between two accounts, in both directions.
     *
     * <h2>Why this is not on {@link Relationship}</h2>
     * {@code Relationship} models <b>settled</b> edges, and every one of its fields is consumed by the
     * visibility algorithm — where a pending request must grant nothing, exactly as a pending follow grants
     * nothing. Putting a request id there would add a field that the gate must remember to ignore, and would
     * make the six-query batch loader pay for it on every feed page, for a value only a profile render wants.
     *
     * <p>So it is a separate, single-pair read, in the same spirit as {@link #mutualFriendCount}: asked for
     * one profile, never as part of a list.
     *
     * <h2>Both directions, because they drive different buttons</h2>
     * An outgoing request means "cancel", and cancelling needs the row's id. An incoming one means "accept or
     * decline", and both need that row's id. Returning only the outgoing half would leave a client rendering
     * "Add friend" for somebody who has already asked — which then fails as a duplicate.
     */
    PendingFriendRequests pendingFriendRequests(UUID viewerId, UUID targetId);

    /**
     * Pending friend requests between a viewer and a target.
     *
     * <p>At most one row can exist per direction: {@code socialgraph_friend_request} has a partial unique
     * index on the pending state. Both being non-null is therefore possible but transient — the reciprocal
     * branch of {@code FriendRequestService.send} completes the friendship rather than leaving two pending
     * rows describing one mutual intention.
     *
     * @param outgoingId a request the viewer sent to the target, or null
     * @param incomingId a request the target sent to the viewer, or null
     */
    record PendingFriendRequests(UUID outgoingId, UUID incomingId) {

        public static final PendingFriendRequests NONE = new PendingFriendRequests(null, null);

        /** True when the viewer has asked and is waiting — the {@code REQUESTED} label. */
        public boolean hasOutgoing() {
            return outgoingId != null;
        }

        public boolean hasIncoming() {
            return incomingId != null;
        }
    }

    /**
     * @param followers accounts following this one
     * @param following accounts this one follows
     * @param friends   accepted mutual friendships
     */
    record Counts(long followers, long following, long friends) {
        public static final Counts ZERO = new Counts(0, 0, 0);
    }

    /**
     * One entry in a graph list.
     *
     * <p>Declared on this port, but the <b>gated</b> reads that produce it are on
     * {@link com.nexora.socialgraph.domain.GraphListService} rather than here. This interface is consumed by
     * {@code privacy}, which means nothing on it can depend on {@code privacy} in return without inverting a
     * dependency the visibility gate already relies on. The record lives here so both sides can name it.
     *
     * @param since when the edge was created. Real context — "following since 2019" — and what a cursor for the
     *              next page would be built from
     */
    record GraphMember(UUID userId, String handle, String displayName, java.time.Instant since) {
    }
}
