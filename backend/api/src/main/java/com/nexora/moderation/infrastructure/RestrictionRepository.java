package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.RestrictionEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface RestrictionRepository extends JpaRepository<RestrictionEntity, UUID> {

    /**
     * An account's currently biting restrictions.
     *
     * <p>The expiry is in the predicate, so a restriction stops applying the instant it expires rather than
     * when the worker next runs. Relying on the worker would mean a restriction outlasting the end time we
     * printed in the notice — which the person experiences as us not honouring our own word, and which is
     * indistinguishable from a bug they cannot report usefully.
     */
    @Query("""
            SELECT r FROM RestrictionEntity r
            WHERE r.userId = :userId
              AND r.liftedAt IS NULL
              AND (r.expiresAt IS NULL OR r.expiresAt > :now)
            """)
    List<RestrictionEntity> findActiveFor(@Param("userId") UUID userId, @Param("now") Instant now);

    /**
     * Whether one capability is restricted. The hot path.
     *
     * <p>Called on every post, comment and message write, so it is a single indexed existence check rather
     * than a list-and-filter. {@code moderation_restriction_active_idx} covers {@code (user_id, capability)}
     * partial on {@code lifted_at IS NULL}.
     */
    @Query("""
            SELECT COUNT(r) > 0 FROM RestrictionEntity r
            WHERE r.userId = :userId AND r.capability = :capability
              AND r.liftedAt IS NULL
              AND (r.expiresAt IS NULL OR r.expiresAt > :now)
            """)
    boolean isRestricted(@Param("userId") UUID userId,
                         @Param("capability") String capability,
                         @Param("now") Instant now);

    @Query("SELECT r FROM RestrictionEntity r WHERE r.decisionId = :decisionId")
    List<RestrictionEntity> findByDecision(@Param("decisionId") UUID decisionId);

    /** Expired restrictions, so the worker can tidy the row and send the "you can post again" notice. */
    @Query("""
            SELECT r FROM RestrictionEntity r
            WHERE r.liftedAt IS NULL AND r.expiresAt IS NOT NULL AND r.expiresAt <= :now
            ORDER BY r.expiresAt
            """)
    List<RestrictionEntity> findExpired(@Param("now") Instant now, Limit limit);
}
