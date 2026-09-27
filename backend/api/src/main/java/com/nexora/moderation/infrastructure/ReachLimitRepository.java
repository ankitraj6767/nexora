package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.ReachLimitEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface ReachLimitRepository extends JpaRepository<ReachLimitEntity, UUID> {

    /**
     * Active limits among a set of items. Expiry is checked here, at read time, rather than trusted to the sweep:
     * a limit that has passed its end is not a limit, whether or not {@code ModerationMaintenanceWorker} has got
     * round to marking it.
     */
    @Query("""
            SELECT DISTINCT r.contentId FROM ReachLimitEntity r
             WHERE r.contentType = :contentType
               AND r.contentId IN :ids
               AND r.liftedAt IS NULL
               AND (r.expiresAt IS NULL OR r.expiresAt > :now)
            """)
    List<UUID> findActiveAmong(@Param("contentType") String contentType,
                               @Param("ids") Collection<UUID> ids,
                               @Param("now") Instant now);

    @Query("""
            SELECT DISTINCT r.contentId FROM ReachLimitEntity r
             WHERE r.contentType = :contentType
               AND r.liftedAt IS NULL
               AND (r.expiresAt IS NULL OR r.expiresAt > :now)
            """)
    List<UUID> findActiveIds(@Param("contentType") String contentType, @Param("now") Instant now, Limit limit);

    List<ReachLimitEntity> findByDecisionId(UUID decisionId);

    /** Limits past their expiry that nothing has marked lifted yet. For the tidying sweep. */
    @Query("""
            SELECT r FROM ReachLimitEntity r
             WHERE r.liftedAt IS NULL AND r.expiresAt IS NOT NULL AND r.expiresAt <= :now
             ORDER BY r.expiresAt
            """)
    List<ReachLimitEntity> findExpired(@Param("now") Instant now, Limit limit);
}
