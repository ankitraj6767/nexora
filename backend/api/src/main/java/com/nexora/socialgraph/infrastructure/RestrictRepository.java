package com.nexora.socialgraph.infrastructure;

import com.nexora.socialgraph.domain.RestrictEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface RestrictRepository extends JpaRepository<RestrictEntity, RestrictEntity.Key> {

    /** Which of {@code owners} restrict {@code viewerId}. */
    @Query("""
            SELECT r.key.ownerId FROM RestrictEntity r
             WHERE r.key.targetId = :viewerId
               AND r.key.ownerId IN :owners
            """)
    List<UUID> findOwnersRestricting(@Param("viewerId") UUID viewerId,
                                     @Param("owners") Collection<UUID> owners);

    @Query("""
            SELECT COUNT(r) > 0 FROM RestrictEntity r
             WHERE r.key.ownerId = :ownerId AND r.key.targetId = :targetId
            """)
    boolean exists(@Param("ownerId") UUID ownerId, @Param("targetId") UUID targetId);

    @Query("SELECT r.key.targetId FROM RestrictEntity r WHERE r.key.ownerId = :ownerId")
    List<UUID> findTargetsOf(@Param("ownerId") UUID ownerId);

    /** Which of {@code targets} {@code ownerId} restricts. Primary-key lookups. */
    @Query("""
            SELECT r.key.targetId FROM RestrictEntity r
             WHERE r.key.ownerId = :ownerId
               AND r.key.targetId IN :targets
            """)
    List<UUID> findTargetsRestrictedAmong(@Param("ownerId") UUID ownerId,
                                          @Param("targets") Collection<UUID> targets);

    /**
     * The owner's restrictions, newest first, first page. Keyset on {@code (created_at, target_id)}, served by
     * {@code socialgraph_restrict_owner_keyset_idx} (V1059); the target id is the tiebreak because the primary
     * key makes it unique per owner and it is already in the response.
     */
    @Query(value = """
            SELECT * FROM socialgraph_restrict r
             WHERE r.owner_id = :ownerId
             ORDER BY r.created_at DESC, r.target_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<RestrictEntity> findByOwnerFirstPage(@Param("ownerId") UUID ownerId, @Param("max") int max);

    @Query(value = """
            SELECT * FROM socialgraph_restrict r
             WHERE r.owner_id = :ownerId
               AND (r.created_at, r.target_id) < (:before, :beforeId)
             ORDER BY r.created_at DESC, r.target_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<RestrictEntity> findByOwnerBefore(@Param("ownerId") UUID ownerId,
                                           @Param("before") java.time.Instant before,
                                           @Param("beforeId") UUID beforeId,
                                           @Param("max") int max);

    /** Dispatches on the cursor. Same contract as {@link FollowRepository#findFollowers}. */
    default List<RestrictEntity> findByOwner(UUID ownerId, java.time.Instant before, UUID beforeId, int max) {
        return before == null
                ? findByOwnerFirstPage(ownerId, max)
                : findByOwnerBefore(ownerId, before, GraphKeyset.idOrLowest(beforeId), max);
    }

    @Modifying
    @Query("""
            DELETE FROM RestrictEntity r
             WHERE r.key.ownerId = :ownerId AND r.key.targetId = :targetId
            """)
    int delete(@Param("ownerId") UUID ownerId, @Param("targetId") UUID targetId);
}
