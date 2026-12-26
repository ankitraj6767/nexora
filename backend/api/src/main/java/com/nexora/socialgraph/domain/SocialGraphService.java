package com.nexora.socialgraph.domain;

import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.infrastructure.BlockRepository;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FriendRequestRepository;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import com.nexora.socialgraph.infrastructure.RestrictRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Resolves relationships, in batch.
 *
 * <h2>Why the batch shape is the important part</h2>
 * The visibility algorithm asks six questions about the author of every piece of content
 * ({@code PRIVACY_MODEL.md} §3.1). A 20-item feed page answered one author at a time is 120 queries; the
 * same page answered here is <b>six</b>, and it stays six at any page size. That is the difference
 * between a privacy gate you can afford to apply everywhere and one people start skipping "just on the
 * hot path" — which is how privacy bugs are actually born.
 *
 * <p>{@link #relationship} exists for genuine single-object reads and is implemented in terms of the
 * batch method, so there is one code path and no chance of the two disagreeing about, say, whether a
 * pending follow counts.
 *
 * <h2>Mutual friend counts are not batched</h2>
 * Deliberately. Each one is an intersection over two friend sets, so N of them is N intersections however
 * they are issued, and only the {@code FRIENDS_OF_FRIENDS} setting needs one. It is therefore computed
 * lazily, for a single pair, and never as part of a page render.
 */
@Service
public class SocialGraphService implements SocialGraph {

    private static final Logger log = LoggerFactory.getLogger(SocialGraphService.class);

    /**
     * Above this, the honest answer is "many".
     *
     * <p>A precise count in the thousands is both a slow query and a number no interface shows.
     */
    private static final int MUTUAL_FRIEND_CAP = 100;

    private final BlockRepository blocks;
    private final FollowRepository follows;
    private final FriendshipRepository friendships;
    private final CloseFriendRepository closeFriends;
    private final RestrictRepository restricts;
    private final MuteRepository mutes;
    private final FriendRequestRepository requests;
    private final Clock clock;
    private final com.nexora.socialgraph.infrastructure.GraphCounterStore counters;

    public SocialGraphService(BlockRepository blocks,
                              FollowRepository follows,
                              FriendshipRepository friendships,
                              CloseFriendRepository closeFriends,
                              RestrictRepository restricts,
                              MuteRepository mutes,
                              FriendRequestRepository requests,
                              Clock clock,
                              com.nexora.socialgraph.infrastructure.GraphCounterStore counters) {
        this.counters = counters;
        this.blocks = blocks;
        this.follows = follows;
        this.friendships = friendships;
        this.closeFriends = closeFriends;
        this.restricts = restricts;
        this.mutes = mutes;
        this.requests = requests;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public Relationship relationship(UUID viewerId, UUID targetId) {
        if (targetId == null) {
            throw new IllegalArgumentException("targetId is required");
        }
        if (viewerId == null) {
            return Relationship.anonymous(targetId);
        }
        if (viewerId.equals(targetId)) {
            return Relationship.ownAccount(viewerId);
        }
        return relationships(viewerId, List.of(targetId))
                .getOrDefault(targetId, Relationship.none(viewerId, targetId));
    }

    /**
     * Six queries, whatever the page size.
     *
     * <p>Every requested id is present in the result. An id with no relationship maps to
     * {@link Relationship#none} rather than being absent, so a caller cannot mistake a missing key for a
     * permissive default — the single most likely way to turn a batch optimisation into a privacy leak.
     */
    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Relationship> relationships(UUID viewerId, Collection<UUID> targetIds) {
        if (targetIds == null || targetIds.isEmpty()) {
            return Map.of();
        }

        // Deduplicated and order-preserving: a feed page routinely contains several posts by the same
        // author, and querying for a repeated id would inflate the IN list for no benefit.
        Set<UUID> ids = new LinkedHashSet<>(targetIds);
        ids.remove(null);
        if (ids.isEmpty()) {
            return Map.of();
        }

        if (viewerId == null) {
            Map<UUID, Relationship> anonymous = new HashMap<>(ids.size());
            ids.forEach(id -> anonymous.put(id, Relationship.anonymous(id)));
            return Map.copyOf(anonymous);
        }

        Instant now = clock.instant();

        // The six queries. Ordered so the cheapest and most decisive comes first, which also means a
        // profiler shows the block check separately from everything else.
        Set<UUID> blocked = Set.copyOf(blocks.findBlockedAmong(viewerId, ids));
        Set<UUID> viewerFollows = Set.copyOf(follows.findActiveFolloweeIdsIn(viewerId, ids));
        Set<UUID> followsViewer = Set.copyOf(follows.findActiveFollowerIdsIn(viewerId, ids));
        Set<UUID> friends = Set.copyOf(friendships.findFriendIdsAmong(viewerId, ids));
        Set<UUID> listsViewerClose = Set.copyOf(closeFriends.findOwnersListing(viewerId, ids));
        Set<UUID> restrictsViewer = Set.copyOf(restricts.findOwnersRestricting(viewerId, ids));
        Set<UUID> muted = Set.copyOf(mutes.findMutedAmong(viewerId, ids, now));

        Map<UUID, Relationship> resolved = new HashMap<>(ids.size());
        for (UUID id : ids) {
            if (id.equals(viewerId)) {
                resolved.put(id, Relationship.ownAccount(viewerId));
                continue;
            }
            resolved.put(id, new Relationship(
                    viewerId,
                    id,
                    false,
                    blocked.contains(id),
                    viewerFollows.contains(id),
                    followsViewer.contains(id),
                    friends.contains(id),
                    listsViewerClose.contains(id),
                    muted.contains(id),
                    restrictsViewer.contains(id),
                    // Not computed in batch. See the class comment.
                    -1));
        }

        log.trace("Resolved {} relationship(s) for viewer {}", resolved.size(), viewerId);
        return Map.copyOf(resolved);
    }

    @Override
    @Transactional
    public OutgoingFollowState outgoingFollowState(UUID viewerId, UUID targetId) {
        if (viewerId == null || targetId == null || viewerId.equals(targetId)) {
            return OutgoingFollowState.NONE;
        }
        // Primary, even when a read replica is configured. A pending follow can be cancelled immediately
        // after the write receipt, and a committed block must not expose an old pending edge.
        if (blocks.existsEitherDirection(viewerId, targetId)) return OutgoingFollowState.BLOCKED;
        return follows.findByFollowerIdAndFolloweeId(viewerId, targetId)
                .map(edge -> edge.isActive() ? OutgoingFollowState.ACTIVE
                        : FollowEntity.State.PENDING.name().equals(edge.getState())
                            ? OutgoingFollowState.PENDING : OutgoingFollowState.NONE)
                .orElse(OutgoingFollowState.NONE);
    }

    @Override
    @Transactional
    public Set<UUID> outgoingPendingFolloweeIdsAmong(UUID viewerId, Collection<UUID> candidateIds) {
        if (viewerId == null || candidateIds == null || candidateIds.isEmpty()) {
            return Set.of();
        }
        Set<UUID> pending = new LinkedHashSet<>(follows.findPendingFolloweeIdsIn(viewerId, Set.copyOf(candidateIds)));
        pending.remove(viewerId);
        if (!pending.isEmpty()) {
            pending.removeAll(blockedAmong(viewerId, pending));
        }
        return Set.copyOf(pending);
    }

    @Override
    @Transactional
    public Optional<UUID> outgoingPendingFriendRequest(UUID viewerId, UUID targetId) {
        if (viewerId == null || targetId == null || viewerId.equals(targetId)) {
            return Optional.empty();
        }
        if (blocks.existsEitherDirection(viewerId, targetId)) {
            throw com.nexora.platform.error.NexoraException.notFound(com.nexora.platform.error.ErrorCode.USER_NOT_FOUND);
        }
        return requests.findPending(viewerId, targetId).map(FriendRequestEntity::getId);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean blockedEitherWay(UUID a, UUID b) {
        if (a == null || b == null || a.equals(b)) {
            return false;
        }
        return blocks.existsEitherDirection(a, b);
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> blockedAmong(UUID viewerId, Collection<UUID> candidateIds) {
        if (viewerId == null || candidateIds == null || candidateIds.isEmpty()) {
            return Set.of();
        }
        return Set.copyOf(blocks.findBlockedAmong(viewerId, Set.copyOf(candidateIds)));
    }

    /** A query cap, not a limit on the safety action of blocking an account. */
    private static final int BLOCK_SNAPSHOT_CAP = 500;

    @Override
    @Transactional
    public BlockSnapshot blockSnapshot(UUID ownerId) {
        if (ownerId == null) {
            return new BlockSnapshot(Set.of(), false);
        }
        Set<UUID> ids = Set.copyOf(blocks.findBlockSnapshotEdges(ownerId, BLOCK_SNAPSHOT_CAP + 1));
        return ids.size() > BLOCK_SNAPSHOT_CAP ? new BlockSnapshot(Set.of(), false)
                : new BlockSnapshot(ids, true);
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> blockedByAmong(UUID blockerId, Collection<UUID> candidateIds) {
        if (blockerId == null || candidateIds == null || candidateIds.isEmpty()) {
            return Set.of();
        }
        return Set.copyOf(blocks.findBlockedByAmong(blockerId, Set.copyOf(candidateIds)));
    }

    /**
     * Counts, from the denormalised counter row.
     *
     * <p>One primary-key read instead of the three {@code COUNT(*)} queries this used to issue, which on an account
     * with a large following was the slowest part of a profile render. Correct because every edge change adjusts
     * the row in its own transaction ({@code GraphCounterStore}); V1053 backfilled it; and
     * {@code GraphCounterReconciliationWorker} reports any row that disagrees with the edges. A missing row reads
     * as zero, which is what an account that has never had an edge has.
     */
    @Override
    @Transactional(readOnly = true)
    public Counts counts(UUID userId) {
        if (userId == null) {
            return Counts.ZERO;
        }
        com.nexora.socialgraph.infrastructure.GraphCounterStore.Counters stored = counters.read(userId);
        return new Counts(stored.followers(), stored.following(), stored.friends());
    }

    @Override
    @Transactional(readOnly = true)
    public boolean restricts(UUID ownerId, UUID targetId) {
        if (ownerId == null || targetId == null || ownerId.equals(targetId)) {
            return false;
        }
        return restricts.exists(ownerId, targetId);
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> restrictingAmong(UUID viewerId, Collection<UUID> ownerIds) {
        if (viewerId == null || ownerIds == null || ownerIds.isEmpty()) {
            return Set.of();
        }
        Set<UUID> ids = new LinkedHashSet<>(ownerIds);
        ids.remove(null);
        ids.remove(viewerId);
        return ids.isEmpty() ? Set.of() : Set.copyOf(restricts.findOwnersRestricting(viewerId, ids));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> restrictedByOwnerAmong(UUID ownerId, Collection<UUID> targetIds) {
        if (ownerId == null || targetIds == null || targetIds.isEmpty()) {
            return Set.of();
        }
        Set<UUID> ids = new LinkedHashSet<>(targetIds);
        ids.remove(null);
        ids.remove(ownerId);
        return ids.isEmpty() ? Set.of() : Set.copyOf(restricts.findTargetsRestrictedAmong(ownerId, ids));
    }

    /**
     * Active follower ids, for feed fan-out.
     *
     * <p>Excludes pending edges. Materialising a post into the timeline of somebody whose follow request has
     * not been approved would grant exactly the visibility that approval exists to withhold, and it would do
     * it invisibly — the requester would see the content without ever appearing as a follower.
     */
    @Override
    @Transactional(readOnly = true)
    public List<UUID> activeFollowerIds(UUID userId, UUID afterFollowerId, int limit) {
        if (userId == null) {
            return List.of();
        }
        return follows.findActiveFollowerIds(userId, afterFollowerId,
                Limit.of(Math.max(limit, 1)));
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> activeFolloweeIdsByReach(UUID userId, int limit) {
        if (userId == null) {
            return List.of();
        }
        return follows.findActiveFolloweeIdsByReach(userId, Math.max(limit, 1));
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> friendIds(UUID userId, int limit) {
        if (userId == null) {
            return List.of();
        }
        return friendships.findFriendIds(userId, Limit.of(Math.max(limit, 1)));
    }

    @Override
    @Transactional(readOnly = true)
    public int mutualFriendCount(UUID viewerId, UUID targetId) {
        if (viewerId == null || targetId == null || viewerId.equals(targetId)) {
            return 0;
        }
        long count = friendships.countMutualFriends(viewerId, targetId);
        return (int) Math.min(count, MUTUAL_FRIEND_CAP);
    }

    /**
     * One query, both directions.
     *
     * <p>Short-circuits before touching the database for an anonymous viewer and for a self-read, which between
     * them are a large share of profile reads — and neither can have a pending request by definition. The
     * {@code NONE} constant rather than a null keeps the caller free of a null check on a value it is about to
     * branch on twice.
     */
    @Override
    @Transactional(readOnly = true)
    public PendingFriendRequests pendingFriendRequests(UUID viewerId, UUID targetId) {
        if (viewerId == null || targetId == null || viewerId.equals(targetId)) {
            return PendingFriendRequests.NONE;
        }

        UUID outgoing = null;
        UUID incoming = null;
        for (FriendRequestEntity request : requests.findPendingBetween(viewerId, targetId)) {
            if (viewerId.equals(request.getRequesterId())) {
                outgoing = request.getId();
            } else {
                incoming = request.getId();
            }
        }
        return outgoing == null && incoming == null
                ? PendingFriendRequests.NONE
                : new PendingFriendRequests(outgoing, incoming);
    }

    /**
     * Fills in {@code mutualFriendCount} on an already-resolved relationship.
     *
     * <p>Called only by the visibility evaluator, and only when it has established that a
     * {@code FRIENDS_OF_FRIENDS} setting is the deciding rule. Anything else would pay for an
     * intersection nobody reads.
     */
    @Transactional(readOnly = true)
    public Relationship withMutualFriendCount(Relationship relationship) {
        if (relationship.viewerId() == null || relationship.self()
                || relationship.mutualFriendCount() >= 0) {
            return relationship;
        }
        return new Relationship(
                relationship.viewerId(),
                relationship.targetId(),
                relationship.self(),
                relationship.blocked(),
                relationship.viewerFollowsTarget(),
                relationship.targetFollowsViewer(),
                relationship.friends(),
                relationship.targetListsViewerAsCloseFriend(),
                relationship.viewerMutedTarget(),
                relationship.targetRestrictsViewer(),
                mutualFriendCount(relationship.viewerId(), relationship.targetId()));
    }
}
