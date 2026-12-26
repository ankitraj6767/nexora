package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The {@link CommunityAccess} implementation.
 *
 * <p>Deliberately thin: it maps repository rows to the port's records and applies the visibility rule, and it
 * contains no decision that {@link CommunityAuthority} does not already make. {@link #canReadContent} is written
 * in terms of the same two predicates the authority uses — membership, then quarantine, then visibility — so the
 * two cannot answer differently for the same viewer.
 *
 * <p>Why not have other modules call {@code CommunityAuthority} directly? Because it takes a
 * {@link com.nexora.platform.security.NexoraPrincipal} and throws, which is right for a request path and wrong
 * for a fan-out worker or a batch filter. The port takes ids and returns booleans, which is what a caller
 * outside a request actually has.
 */
@Service
public class CommunityAccessImpl implements CommunityAccess {

    /** Hard ceiling on any single fan-out page, whatever the caller asks for. */
    private static final int MAX_PAGE = 500;

    private final CommunityRepository communities;
    private final MembershipRepository memberships;
    private final BanRepository bans;
    private final Clock clock;

    public CommunityAccessImpl(CommunityRepository communities,
                              MembershipRepository memberships,
                              BanRepository bans,
                              Clock clock) {
        this.communities = communities;
        this.memberships = memberships;
        this.bans = bans;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Summary> summary(UUID communityId) {
        Instant now = clock.instant();
        return communities.findActiveById(communityId).map(community -> toSummary(community, now));
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<UUID> reportableShellOwner(UUID communityId, UUID viewerId) {
        return viewerId == null ? Optional.empty() : communities.findReportableShellOwner(communityId, viewerId);
    }

    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public Optional<UUID> lockReportableShellOwner(UUID communityId, UUID viewerId, UUID expectedOwnerId) {
        if (viewerId == null || expectedOwnerId == null) {
            return Optional.empty();
        }
        // Same order as transfer/removal: memberships, then the live community row. Scalar re-read avoids
        // retaining the preliminary JPA snapshot after a concurrent membership or ownership change.
        java.util.stream.Stream.of(viewerId, expectedOwnerId).distinct().sorted()
                .forEach(userId -> memberships.lockCurrentMembership(communityId, userId));
        if (communities.lockCurrentOwner(communityId).isEmpty()) {
            return Optional.empty();
        }
        return communities.findReportableShellOwner(communityId, viewerId);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Summary> summaries(Collection<UUID> communityIds) {
        if (communityIds == null || communityIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Summary> byId = new LinkedHashMap<>();
        Instant now = clock.instant();
        for (CommunityEntity community : communities.findAllActiveByIdIn(communityIds)) {
            byId.put(community.getId(), toSummary(community, now));
        }
        return Map.copyOf(byId);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean isActiveMember(UUID communityId, UUID userId) {
        return userId != null && memberships.findActive(communityId, userId).isPresent();
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<CommunityRole> roleOf(UUID communityId, UUID userId) {
        if (userId == null) {
            return Optional.empty();
        }
        return memberships.findActive(communityId, userId).map(MembershipEntity::getCommunityRole);
    }

    /**
     * Whether this viewer may read the community's contents.
     *
     * <p>Members always may, including in a quarantined community — that is the difference between quarantine and
     * deletion, and it matters because the members are often the ones reporting it. A non-member may only for a
     * {@code PUBLIC} community that is not quarantined.
     *
     * <p>A missing or deleted community answers {@code false} rather than throwing. The caller is another module
     * deciding what to show; a thrown exception here would turn a stale reference in somebody else's table into a
     * 500 on a read path.
     */
    @Override
    @Transactional(readOnly = true)
    public boolean canReadContent(UUID communityId, UUID viewerId) {
        Optional<CommunityEntity> maybe = communities.findActiveById(communityId);
        if (maybe.isEmpty()) {
            return false;
        }
        CommunityEntity community = maybe.get();
        if (isActiveMember(communityId, viewerId)) {
            return true;
        }
        return !community.isQuarantinedAt(clock.instant())
                && community.getVisibility().contentReadableWithoutMembership();
    }

    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void requireCurrentModeratorForPostMutation(UUID communityId, UUID actorId) {
        if (actorId == null) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        String current = memberships.lockCurrentMembership(communityId, actorId).orElse("");
        if (!"OWNER:ACTIVE".equals(current) && !"MODERATOR:ACTIVE".equals(current)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        UUID owner = communities.lockCurrentOwner(communityId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        if ("OWNER:ACTIVE".equals(current) && !actorId.equals(owner)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    @Override
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void requireGrowthOpenForUpdate(UUID communityId) {
        CommunityAuthority.requireGrowthOpen(communities, communityId, clock.instant());
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> activeMembersAmong(UUID communityId, Collection<UUID> candidateIds) {
        if (candidateIds == null || candidateIds.isEmpty()) {
            return Set.of();
        }
        return Set.copyOf(memberships.findActiveMemberIdsAmong(communityId, candidateIds));
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> activeMemberIds(UUID communityId, UUID afterUserId, int limit) {
        return memberships.findActiveMemberIds(communityId, afterUserId,
                Limit.of(Math.max(1, Math.min(limit, MAX_PAGE))));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> recommendableAmong(UUID viewerId, Collection<UUID> candidateIds) {
        if (viewerId == null || candidateIds == null || candidateIds.isEmpty()) {
            return Set.of();
        }
        return Set.copyOf(communities.recommendableAmong(viewerId, Set.copyOf(candidateIds), clock.instant()));
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> membershipsOf(UUID userId, int limit) {
        if (userId == null) {
            return List.of();
        }
        return memberships
                .findActiveMembershipsOf(userId, Limit.of(Math.max(1, Math.min(limit, MAX_PAGE))))
                .stream()
                .map(MembershipEntity::getCommunityId)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> moderatorIds(UUID communityId, int limit) {
        if (communityId == null) {
            return List.of();
        }
        return memberships.findModerators(communityId, Limit.of(Math.max(1, Math.min(limit, MAX_PAGE))))
                .stream()
                .map(MembershipEntity::getUserId)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public boolean isBanned(UUID communityId, UUID userId) {
        return userId != null && bans.isBanned(communityId, userId, clock.instant());
    }

    /**
     * {@inheritDoc}
     *
     * <p>Membership is the grant. {@link #canReadContent} is deliberately not consulted: a
     * non-member of a {@code PUBLIC} community may read its posts over HTTP and still must not
     * attach to the live channel, which is what {@code IsCommunityMember} requires. Ban is
     * checked separately so a banned account cannot keep a subscription by racing a stale
     * membership row.
     */
    @Override
    @Transactional(readOnly = true)
    public boolean canSubscribeRealtime(UUID communityId, UUID userId) {
        if (communityId == null || userId == null) {
            return false;
        }
        if (communities.findActiveById(communityId).isEmpty()) {
            return false;
        }
        if (isBanned(communityId, userId)) {
            return false;
        }
        return isActiveMember(communityId, userId);
    }

    /**
     * {@inheritDoc}
     *
     * <p>Not {@code readOnly}, unlike every other method here — this is the port's one write. It deliberately
     * does not verify that the community exists or that the caller may write to it: the caller has already
     * created a post in it, which required both. A second check here would be a second implementation of the
     * write gate, and the one in {@code PostService} is the one that has to be right.
     *
     * <p>A missing community updates zero rows and is not an error. That happens when a community is closed
     * between a post being written and its counter moving, and failing here would roll back a post deletion
     * because the community it belonged to had gone.
     */
    @Override
    @Transactional
    public void adjustPostCount(UUID communityId, int delta) {
        if (communityId == null || delta == 0) {
            return;
        }
        // Return value deliberately ignored. Zero rows means the community is gone, which is not an error here:
        // it happens when a community is closed between a post being written and its counter moving, and
        // throwing would roll back a post deletion because the community it belonged to no longer exists.
        communities.adjustPostCount(communityId, delta);
    }

    private static Summary toSummary(CommunityEntity community, Instant now) {
        return new Summary(
                community.getId(),
                community.getSlug(),
                community.getName(),
                community.getVisibility(),
                community.getOwnerId(),
                community.getMemberCount(),
                community.isQuarantinedAt(now),
                community.isPostApprovalRequired());
    }
}
