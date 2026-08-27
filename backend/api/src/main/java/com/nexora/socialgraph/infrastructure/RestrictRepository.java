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

    @Modifying
    @Query("""
            DELETE FROM RestrictEntity r
             WHERE r.key.ownerId = :ownerId AND r.key.targetId = :targetId
            """)
    int delete(@Param("ownerId") UUID ownerId, @Param("targetId") UUID targetId);
}
