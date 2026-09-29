package com.nexora.socialgraph.infrastructure;

import com.nexora.socialgraph.domain.CloseFriendEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface CloseFriendRepository
        extends JpaRepository<CloseFriendEntity, CloseFriendEntity.Key> {

    /**
     * Which of {@code owners} list {@code viewerId} as a close friend.
     *
     * <p>Note the direction: the <b>owner</b> (the content author) is the one who granted, and the viewer
     * is the target. Reversing it would show a close-friends post to anyone who had added the author,
     * which inverts the entire meaning of the audience.
     */
    @Query("""
            SELECT c.key.ownerId FROM CloseFriendEntity c
             WHERE c.key.targetId = :viewerId
               AND c.key.ownerId IN :owners
            """)
    List<UUID> findOwnersListing(@Param("viewerId") UUID viewerId,
                                 @Param("owners") Collection<UUID> owners);

    @Query("""
            SELECT COUNT(c) > 0 FROM CloseFriendEntity c
             WHERE c.key.ownerId = :ownerId AND c.key.targetId = :targetId
            """)
    boolean exists(@Param("ownerId") UUID ownerId, @Param("targetId") UUID targetId);

    @Query("SELECT c.key.targetId FROM CloseFriendEntity c WHERE c.key.ownerId = :ownerId")
    List<UUID> findTargetsOf(@Param("ownerId") UUID ownerId);

    /**
     * The owner's close friends, newest grant first, first page. Keyset on {@code (created_at, target_id)},
     * served by {@code socialgraph_close_friend_owner_keyset_idx} (V1059).
     */
    @Query(value = """
            SELECT * FROM socialgraph_close_friend c
             WHERE c.owner_id = :ownerId
             ORDER BY c.created_at DESC, c.target_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<CloseFriendEntity> findByOwnerFirstPage(@Param("ownerId") UUID ownerId, @Param("max") int max);

    @Query(value = """
            SELECT * FROM socialgraph_close_friend c
             WHERE c.owner_id = :ownerId
               AND (c.created_at, c.target_id) < (:before, :beforeId)
             ORDER BY c.created_at DESC, c.target_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<CloseFriendEntity> findByOwnerBefore(@Param("ownerId") UUID ownerId,
                                              @Param("before") java.time.Instant before,
                                              @Param("beforeId") UUID beforeId,
                                              @Param("max") int max);

    /** Dispatches on the cursor. Same contract as {@link FollowRepository#findFollowers}. */
    default List<CloseFriendEntity> findByOwner(UUID ownerId, java.time.Instant before, UUID beforeId,
                                                int max) {
        return before == null
                ? findByOwnerFirstPage(ownerId, max)
                : findByOwnerBefore(ownerId, before, GraphKeyset.idOrLowest(beforeId), max);
    }

    @Modifying
    @Query("""
            DELETE FROM CloseFriendEntity c
             WHERE (c.key.ownerId = :one AND c.key.targetId = :other)
                OR (c.key.ownerId = :other AND c.key.targetId = :one)
            """)
    int deleteBothDirections(@Param("one") UUID one, @Param("other") UUID other);

    @Query("SELECT COUNT(c) FROM CloseFriendEntity c WHERE c.key.ownerId = :ownerId")
    long countForOwner(@Param("ownerId") UUID ownerId);
}
