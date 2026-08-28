package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.StrikeEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface StrikeRepository extends JpaRepository<StrikeEntity, UUID> {

    @Query("""
            SELECT s FROM StrikeEntity s
            WHERE s.userId = :userId AND s.state = 'ACTIVE'
            ORDER BY s.issuedAt DESC
            """)
    List<StrikeEntity> findActiveFor(@Param("userId") UUID userId);

    /**
     * An account's visible strike history.
     *
     * <p>Expunged strikes are excluded <b>here</b> rather than filtered by the caller. A strike removed by a
     * successful appeal must not appear in the account's own history at all: rendering it as "expunged" tells
     * somebody we still think they did it, which is the opposite of what overturning a decision means.
     */
    @Query("""
            SELECT s FROM StrikeEntity s
            WHERE s.userId = :userId AND s.state <> 'EXPUNGED'
            ORDER BY s.issuedAt DESC
            """)
    List<StrikeEntity> findVisibleHistoryFor(@Param("userId") UUID userId, Limit limit);

    @Query("SELECT s FROM StrikeEntity s WHERE s.decisionId = :decisionId")
    List<StrikeEntity> findByDecision(@Param("decisionId") UUID decisionId);

    /**
     * Strikes past their expiry, for the decay worker to materialise.
     *
     * <p>The worker only updates {@code state} so the {@code ACTIVE} partial index stays a useful filter. It is
     * not what makes a strike stop counting — {@code effectiveWeightAt} computes that from timestamps, so a
     * worker that has not run for a week does not leave every account carrying a heavier history than it
     * should.
     */
    @Query("""
            SELECT s FROM StrikeEntity s
            WHERE s.state = 'ACTIVE' AND s.expiresAt <= :now
            ORDER BY s.expiresAt
            """)
    List<StrikeEntity> findExpired(@Param("now") Instant now, Limit limit);
}
