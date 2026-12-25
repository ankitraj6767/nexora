package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.JoinRequestEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface JoinRequestRepository extends JpaRepository<JoinRequestEntity, UUID> {

    /**
     * The one pending request for a pair, if there is one.
     *
     * <p>Guaranteed to be at most one row by {@code communities_join_request_pending_unique}, a partial unique
     * index on {@code (community_id, user_id) WHERE state = 'PENDING'}. Returning {@link Optional} rather than a
     * list therefore states an invariant the database enforces, instead of hiding a possible second row behind
     * a {@code findFirst}.
     */
    @Query("""
            SELECT r FROM JoinRequestEntity r
             WHERE r.communityId = :communityId AND r.userId = :userId AND r.state = 'PENDING'
            """)
    Optional<JoinRequestEntity> findPending(@Param("communityId") UUID communityId,
                                            @Param("userId") UUID userId);

    /** Moderator decision, scoped to the path community and locked only while still pending. */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM JoinRequestEntity r WHERE r.id = :id AND r.communityId = :communityId AND r.state = 'PENDING'")
    Optional<JoinRequestEntity> lockPendingInCommunity(@Param("id") UUID id, @Param("communityId") UUID communityId);

    /** Applicant withdrawal competes for the same pending row, without revealing another account's request. */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM JoinRequestEntity r WHERE r.id = :id AND r.userId = :userId AND r.state = 'PENDING'")
    Optional<JoinRequestEntity> lockOwnPending(@Param("id") UUID id, @Param("userId") UUID userId);

    /** Ban closes a pending request under the same lock before changing membership. */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM JoinRequestEntity r WHERE r.communityId = :communityId AND r.userId = :userId AND r.state = 'PENDING'")
    Optional<JoinRequestEntity> lockPendingPair(@Param("communityId") UUID communityId, @Param("userId") UUID userId);

    /** Whether this account has any pending request across a set of communities. For discovery cards. */
    @Query("""
            SELECT r.communityId FROM JoinRequestEntity r
             WHERE r.userId = :userId AND r.state = 'PENDING' AND r.communityId IN :communityIds
            """)
    List<UUID> findCommunityIdsWithPendingRequest(@Param("userId") UUID userId,
                                                  @Param("communityIds") java.util.Collection<UUID> communityIds);

    @Query("""
            SELECT COUNT(r) FROM JoinRequestEntity r
             WHERE r.communityId = :communityId AND r.state = 'PENDING'
            """)
    long countPending(@Param("communityId") UUID communityId);

    // ------------------------------------------------------------------ the moderator queue
    //
    // Oldest first, matching communities_join_request_queue_idx (community_id, created_at) WHERE PENDING.
    //
    // Oldest-first rather than newest-first deliberately: a queue worked newest-first starves its oldest
    // entries, and the oldest entry is somebody who has been waiting longest for an answer. Newest-first
    // queues are how "I applied months ago and never heard back" happens.

    @Query("""
            SELECT r FROM JoinRequestEntity r
             WHERE r.communityId = :communityId AND r.state = 'PENDING'
             ORDER BY r.createdAt ASC, r.id ASC
            """)
    List<JoinRequestEntity> findQueueFirstPage(@Param("communityId") UUID communityId, Limit limit);

    @Query("""
            SELECT r FROM JoinRequestEntity r
             WHERE r.communityId = :communityId AND r.state = 'PENDING'
               AND (r.createdAt > :after OR (r.createdAt = :after AND r.id > :afterId))
             ORDER BY r.createdAt ASC, r.id ASC
            """)
    List<JoinRequestEntity> findQueueAfter(@Param("communityId") UUID communityId,
                                           @Param("after") Instant after,
                                           @Param("afterId") UUID afterId,
                                           Limit limit);

    default List<JoinRequestEntity> findQueue(UUID communityId, Instant after, UUID afterId, Limit limit) {
        return after == null || afterId == null
                ? findQueueFirstPage(communityId, limit)
                : findQueueAfter(communityId, after, afterId, limit);
    }

    // ------------------------------------------------------------------ the applicant's own view

    @Query("""
            SELECT r FROM JoinRequestEntity r
             WHERE r.userId = :userId AND r.state = 'PENDING'
             ORDER BY r.createdAt DESC
            """)
    List<JoinRequestEntity> findOwnPending(@Param("userId") UUID userId, Limit limit);

    /** Every row for an account. The erasure path. */
    @Query("SELECT r FROM JoinRequestEntity r WHERE r.userId = :userId")
    List<JoinRequestEntity> findAllForUser(@Param("userId") UUID userId);
}
