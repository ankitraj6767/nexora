package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.InviteEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface InviteRepository extends JpaRepository<InviteEntity, UUID> {

    /**
     * The one invite row for a community and invitee, whatever its state.
     *
     * <p>At most one by {@code communities_invite_unique} on {@code (community_id, invitee_id)} — note the
     * inviter is deliberately not part of that key, which is the anti-nag rule explained on
     * {@link InviteEntity}. So this is the lookup that decides whether a new invitation may be created at all,
     * and returning {@link Optional} states the constraint rather than papering over a second row.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT i FROM InviteEntity i WHERE i.communityId = :communityId AND i.inviteeId = :inviteeId")
    Optional<InviteEntity> lockForInvitee(@Param("communityId") UUID communityId,
                                          @Param("inviteeId") UUID inviteeId);

    /**
     * Loads an invitation while proving it is addressed to the caller.
     *
     * <p>The invitee id is part of the query. Accepting an invitation is the one action where an id from a URL
     * is enough to change somebody's membership, so "is this mine" has to be part of the lookup rather than a
     * comparison somebody can forget to write.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT i FROM InviteEntity i WHERE i.id = :id AND i.inviteeId = :inviteeId")
    Optional<InviteEntity> lockOwn(@Param("id") UUID id, @Param("inviteeId") UUID inviteeId);

    // ------------------------------------------------------------------ the invitee's list
    // First bound raw owner rows by keyset, then filter the bounded IDs in one same-module eligibility query.
    // Filtering before LIMIT would let a tray composed entirely of closed communities scan without a work cap.

    @Query("""
            SELECT i FROM InviteEntity i
             WHERE i.inviteeId = :inviteeId AND i.state = 'PENDING'
             ORDER BY i.createdAt DESC, i.id DESC
            """)
    List<InviteEntity> findPendingForInviteeFirstPage(@Param("inviteeId") UUID inviteeId, Limit limit);

    @Query("""
            SELECT i FROM InviteEntity i
             WHERE i.inviteeId = :inviteeId AND i.state = 'PENDING'
               AND (i.createdAt < :before OR (i.createdAt = :before AND i.id < :beforeId))
             ORDER BY i.createdAt DESC, i.id DESC
            """)
    List<InviteEntity> findPendingForInviteeAfter(@Param("inviteeId") UUID inviteeId,
                                                  @Param("before") Instant before,
                                                  @Param("beforeId") UUID beforeId,
                                                  Limit limit);

    default List<InviteEntity> findPendingForInvitee(UUID inviteeId, Instant before, UUID beforeId,
                                                     Limit limit) {
        return before == null || beforeId == null ? findPendingForInviteeFirstPage(inviteeId, limit)
                : findPendingForInviteeAfter(inviteeId, before, beforeId, limit);
    }

    @Query("""
            SELECT i.id FROM InviteEntity i
             WHERE i.inviteeId = :inviteeId AND i.state = 'PENDING' AND i.id IN :ids
               AND EXISTS (SELECT c.id FROM CommunityEntity c WHERE c.id = i.communityId
                       AND c.deletedAt IS NULL AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now))
               AND NOT EXISTS (SELECT b.communityId FROM BanEntity b WHERE b.communityId = i.communityId
                       AND b.userId = :inviteeId AND (b.expiresAt IS NULL OR b.expiresAt > :now))
            """)
    List<UUID> eligibleAmong(@Param("inviteeId") UUID inviteeId, @Param("now") Instant now,
                             @Param("ids") java.util.Collection<UUID> ids);

    /**
     * Pending invitations one member has issued for one community.
     *
     * <p>Backs the per-member invitation ceiling. Without a ceiling, "members may invite" is an unbounded
     * outbound-message capability handed to anybody who joins, which is precisely the shape a spammer looks for.
     */
    @Query("""
            SELECT COUNT(i) FROM InviteEntity i
             WHERE i.communityId = :communityId AND i.inviterId = :inviterId AND i.state = 'PENDING'
            """)
    long countPendingFromInviter(@Param("communityId") UUID communityId,
                                 @Param("inviterId") UUID inviterId);

    /** Every row naming an account on either side. The erasure path. */
    @Query("SELECT i FROM InviteEntity i WHERE i.inviteeId = :userId OR i.inviterId = :userId")
    List<InviteEntity> findAllInvolving(@Param("userId") UUID userId);
}
