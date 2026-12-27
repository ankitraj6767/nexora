package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.MembershipEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface MembershipRepository
        extends JpaRepository<MembershipEntity, MembershipEntity.Key> {

    /**
     * The membership check every gated read and write in the module starts with.
     *
     * <p>Filters on {@code ACTIVE} inside the query rather than leaving it to the caller. A caller that loaded a
     * departed row and then remembered to check the status would work; one that forgot would grant a removed
     * member the access they were removed to prevent. That has to be impossible, not unlikely.
     */
    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.userId = :userId AND m.status = 'ACTIVE'
            """)
    Optional<MembershipEntity> findActive(@Param("communityId") UUID communityId,
                                          @Param("userId") UUID userId);

    /**
     * Current scalar role/status, not a potentially stale managed membership. All related role/lifecycle
     * writes acquire these rows in user-id order before changing the community/counters.
     */
    @Query(value = """
            SELECT community_role || ':' || status FROM communities_membership
             WHERE community_id=:communityId AND user_id=:userId FOR NO KEY UPDATE
            """, nativeQuery = true)
    Optional<String> lockCurrentMembership(@Param("communityId") UUID communityId, @Param("userId") UUID userId);

    /** Includes {@code LEFT} and {@code REMOVED}. For rejoining, and for telling the two apart. */
    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.userId = :userId
            """)
    Optional<MembershipEntity> findAnyStatus(@Param("communityId") UUID communityId,
                                             @Param("userId") UUID userId);

    @Query("""
            SELECT COUNT(m) FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.status = 'ACTIVE'
            """)
    long countActive(@Param("communityId") UUID communityId);

    /**
     * Everyone who can moderate, for notifying the approval queue.
     *
     * <p>Bounded by {@code limit} because this is a notification fan-out target. A community with a hundred
     * moderators is unusual and is exactly the case where an unbounded list would turn one join request into a
     * hundred notification writes inside one request.
     */
    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.status = 'ACTIVE'
               AND m.communityRole IN ('MODERATOR', 'OWNER')
             ORDER BY m.joinedAt ASC
            """)
    List<MembershipEntity> findModerators(@Param("communityId") UUID communityId, Limit limit);

    // ------------------------------------------------------------------ roster
    //
    // Newest members first, matching communities_membership_roster_idx (community_id, joined_at DESC).
    // Split first-page / next-page for the untyped-null reason documented on CommunityRepository.

    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.status = 'ACTIVE'
             ORDER BY m.joinedAt DESC, m.userId DESC
            """)
    List<MembershipEntity> findRosterFirstPage(@Param("communityId") UUID communityId, Limit limit);

    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.status = 'ACTIVE'
               AND (m.joinedAt < :before OR (m.joinedAt = :before AND m.userId < :beforeUserId))
             ORDER BY m.joinedAt DESC, m.userId DESC
            """)
    List<MembershipEntity> findRosterAfter(@Param("communityId") UUID communityId,
                                           @Param("before") Instant before,
                                           @Param("beforeUserId") UUID beforeUserId,
                                           Limit limit);

    /** Dispatches on the cursor. {@code joinedAt} is not unique, so the user id is the tiebreak. */
    default List<MembershipEntity> findRoster(UUID communityId, Instant before, UUID beforeUserId,
                                              Limit limit) {
        return before == null || beforeUserId == null
                ? findRosterFirstPage(communityId, limit)
                : findRosterAfter(communityId, before, beforeUserId, limit);
    }

    // ------------------------------------------------------------------ batch and fan-out

    /**
     * Which of these accounts are active members. One query whatever the size.
     *
     * <p>Exists so a caller can filter a candidate set without asking about each id in turn, which is the N+1
     * that {@code QueryCountAssertion} fails the build over.
     */
    @Query("""
            SELECT m.userId FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.status = 'ACTIVE' AND m.userId IN :userIds
            """)
    List<UUID> findActiveMemberIdsAmong(@Param("communityId") UUID communityId,
                                        @Param("userIds") Collection<UUID> userIds);

    /**
     * Active member ids for fan-out, keyset-paged by user id.
     *
     * <p>Paged by id rather than by {@code joinedAt} because a fan-out has to visit every member exactly once,
     * and {@code joinedAt} is not unique — two members who joined in the same millisecond would let a page
     * boundary drop one of them, which for a fan-out means a member who silently never receives anything.
     */
    @Query("""
            SELECT m.userId FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.status = 'ACTIVE'
             ORDER BY m.userId ASC
            """)
    List<UUID> findActiveMemberIdsFirstPage(@Param("communityId") UUID communityId, Limit limit);

    @Query("""
            SELECT m.userId FROM MembershipEntity m
             WHERE m.communityId = :communityId AND m.status = 'ACTIVE' AND m.userId > :afterUserId
             ORDER BY m.userId ASC
            """)
    List<UUID> findActiveMemberIdsAfter(@Param("communityId") UUID communityId,
                                        @Param("afterUserId") UUID afterUserId,
                                        Limit limit);

    default List<UUID> findActiveMemberIds(UUID communityId, UUID afterUserId, Limit limit) {
        return afterUserId == null
                ? findActiveMemberIdsFirstPage(communityId, limit)
                : findActiveMemberIdsAfter(communityId, afterUserId, limit);
    }

    // ------------------------------------------------------------------ the member's own view

    /**
     * Communities this account is an active member of, newest first.
     *
     * <p>Uses {@code communities_membership_user_keyset_idx} (V1059, which replaced V1009's
     * {@code communities_membership_user_idx}), partial on {@code status = 'ACTIVE'} and already in this
     * order — so this is
     * an index-only scan over exactly the rows it returns rather than a filter over every community the account
     * has ever been in.
     */
    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.userId = :userId AND m.status = 'ACTIVE'
             ORDER BY m.joinedAt DESC, m.communityId DESC
            """)
    List<MembershipEntity> findActiveMembershipsOf(@Param("userId") UUID userId, Limit limit);

    /** Scalar own live membership keys: a projection must not reuse stale managed membership rows. */
    interface OwnMineRow {
        UUID getCommunityId();
        Instant getJoinedAt();
        String getRole();
    }

    String OWN_MINE_SELECT = """
            SELECT m.communityId AS communityId, m.joinedAt AS joinedAt, m.communityRole AS role
              FROM MembershipEntity m
             WHERE m.userId=:userId AND m.status='ACTIVE'
               AND EXISTS (SELECT 1 FROM CommunityEntity c WHERE c.id=m.communityId AND c.deletedAt IS NULL)
            """;

    @Query(OWN_MINE_SELECT + " ORDER BY m.joinedAt DESC,m.communityId DESC")
    List<OwnMineRow> findOwnMineFirst(@Param("userId") UUID userId, Limit limit);

    @Query(OWN_MINE_SELECT + """
             AND (m.joinedAt<:before OR (m.joinedAt=:before AND m.communityId<:beforeId))
            ORDER BY m.joinedAt DESC,m.communityId DESC
            """)
    List<OwnMineRow> findOwnMineAfter(@Param("userId") UUID userId, @Param("before") Instant before,
                                     @Param("beforeId") UUID beforeId, Limit limit);

    @Query(OWN_MINE_SELECT + " AND m.communityId IN :ids")
    List<OwnMineRow> findOwnMineCurrentIn(@Param("userId") UUID userId, @Param("ids") Collection<UUID> ids);

    // ------------------------------------------------------------------ a profile's Communities tab
    //
    // Keyset on (joined_at, community_id), newest membership first, served by
    // communities_membership_user_keyset_idx (V1059). The visibility rule is in the query, not applied after it,
    // so a page cannot come back silently short because a filter removed rows after the limit. Split into owner
    // and viewer forms, and first and next page, for the untyped-null reason documented on CommunityRepository.

    /** The owner's own tab: every live community they are in, whatever its visibility. */
    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.userId = :userId AND m.status = 'ACTIVE'
               AND EXISTS (SELECT 1 FROM CommunityEntity c
                            WHERE c.id = m.communityId AND c.deletedAt IS NULL)
             ORDER BY m.joinedAt DESC, m.communityId DESC
            """)
    List<MembershipEntity> findOwnProfileCommunitiesFirstPage(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.userId = :userId AND m.status = 'ACTIVE'
               AND (m.joinedAt < :before OR (m.joinedAt = :before AND m.communityId < :beforeId))
               AND EXISTS (SELECT 1 FROM CommunityEntity c
                            WHERE c.id = m.communityId AND c.deletedAt IS NULL)
             ORDER BY m.joinedAt DESC, m.communityId DESC
            """)
    List<MembershipEntity> findOwnProfileCommunitiesAfter(@Param("userId") UUID userId,
                                                          @Param("before") Instant before,
                                                          @Param("beforeId") UUID beforeId,
                                                          Limit limit);

    /**
     * Somebody else's tab, as {@code viewerId} may see it: live, unquarantined {@code PUBLIC} communities, plus
     * {@code RESTRICTED} ones the viewer is also an active member of. {@code PRIVATE} never — its existence is
     * secret, and being a co-member does not make it the profile's to announce.
     */
    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.userId = :userId AND m.status = 'ACTIVE'
               AND EXISTS (SELECT 1 FROM CommunityEntity c
                            WHERE c.id = m.communityId AND c.deletedAt IS NULL AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now)
                              AND (c.visibility = 'PUBLIC'
                                   OR (c.visibility = 'RESTRICTED'
                                       AND EXISTS (SELECT 1 FROM MembershipEntity v
                                                    WHERE v.communityId = m.communityId
                                                      AND v.userId = :viewerId AND v.status = 'ACTIVE'))))
             ORDER BY m.joinedAt DESC, m.communityId DESC
            """)
    List<MembershipEntity> findProfileCommunitiesFirstPage(@Param("userId") UUID userId,
                                                           @Param("viewerId") UUID viewerId,
                                                           @Param("now") Instant now,
                                                           Limit limit);

    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.userId = :userId AND m.status = 'ACTIVE'
               AND (m.joinedAt < :before OR (m.joinedAt = :before AND m.communityId < :beforeId))
               AND EXISTS (SELECT 1 FROM CommunityEntity c
                            WHERE c.id = m.communityId AND c.deletedAt IS NULL AND (c.quarantinedAt IS NULL OR c.quarantineExpiresAt <= :now)
                              AND (c.visibility = 'PUBLIC'
                                   OR (c.visibility = 'RESTRICTED'
                                       AND EXISTS (SELECT 1 FROM MembershipEntity v
                                                    WHERE v.communityId = m.communityId
                                                      AND v.userId = :viewerId AND v.status = 'ACTIVE'))))
             ORDER BY m.joinedAt DESC, m.communityId DESC
            """)
    List<MembershipEntity> findProfileCommunitiesAfter(@Param("userId") UUID userId,
                                                       @Param("viewerId") UUID viewerId,
                                                       @Param("before") Instant before,
                                                       @Param("beforeId") UUID beforeId,
                                                       @Param("now") Instant now,
                                                       Limit limit);

    /**
     * Dispatches on who is asking and on the cursor.
     *
     * @param viewerId the caller; equal to {@code userId} for the owner's own tab
     */
    default List<MembershipEntity> findProfileCommunities(UUID userId, UUID viewerId, Instant before,
                                                          UUID beforeId, Instant now, Limit limit) {
        boolean own = userId.equals(viewerId);
        boolean first = before == null || beforeId == null;
        if (own) {
            return first
                    ? findOwnProfileCommunitiesFirstPage(userId, limit)
                    : findOwnProfileCommunitiesAfter(userId, before, beforeId, limit);
        }
        return first
                ? findProfileCommunitiesFirstPage(userId, viewerId, now, limit)
                : findProfileCommunitiesAfter(userId, viewerId, before, beforeId, now, limit);
    }

    /**
     * The caller's memberships across a specific set of communities, in one query.
     *
     * <p>What keeps a discovery page from being N+1: twenty community cards each need "am I in this one", and
     * that is one query here rather than twenty.
     */
    @Query("""
            SELECT m FROM MembershipEntity m
             WHERE m.userId = :userId AND m.communityId IN :communityIds
            """)
    List<MembershipEntity> findMembershipsIn(@Param("userId") UUID userId,
                                             @Param("communityIds") Collection<UUID> communityIds);

    /** Every row for an account, any status. The erasure path. */
    @Query("SELECT m FROM MembershipEntity m WHERE m.userId = :userId")
    List<MembershipEntity> findAllForUser(@Param("userId") UUID userId);
}
