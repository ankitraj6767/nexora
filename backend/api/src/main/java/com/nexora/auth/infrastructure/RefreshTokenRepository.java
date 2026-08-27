package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.RefreshTokenEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface RefreshTokenRepository extends JpaRepository<RefreshTokenEntity, UUID> {

    /**
     * Looks a token up by digest.
     *
     * <p>Returns the row whatever its state — used, revoked or expired. The caller <b>needs</b> the used
     * ones: finding a used token is what triggers family revocation, and a query that filtered them out
     * would make the replay indistinguishable from an unknown token.
     */
    Optional<RefreshTokenEntity> findByTokenHash(byte[] tokenHash);

    /**
     * Revokes an entire lineage.
     *
     * <p>The response to a replayed token. Every device descended from that one login loses its
     * refresh ability at once ({@code THREAT_MODEL.md} T-03).
     */
    @Modifying
    @Query("""
            UPDATE RefreshTokenEntity t
               SET t.revokedAt = :now, t.revokeReason = :reason
             WHERE t.familyId = :familyId
               AND t.revokedAt IS NULL
            """)
    int revokeFamily(@Param("familyId") UUID familyId,
                     @Param("reason") String reason,
                     @Param("now") Instant now);

    @Modifying
    @Query("""
            UPDATE RefreshTokenEntity t
               SET t.revokedAt = :now, t.revokeReason = :reason
             WHERE t.sessionId = :sessionId
               AND t.revokedAt IS NULL
            """)
    int revokeBySession(@Param("sessionId") UUID sessionId,
                        @Param("reason") String reason,
                        @Param("now") Instant now);

    @Modifying
    @Query("""
            UPDATE RefreshTokenEntity t
               SET t.revokedAt = :now, t.revokeReason = :reason
             WHERE t.userId = :userId
               AND t.revokedAt IS NULL
               AND (:exceptSessionId IS NULL OR t.sessionId <> :exceptSessionId)
            """)
    int revokeAllForUser(@Param("userId") UUID userId,
                         @Param("exceptSessionId") UUID exceptSessionId,
                         @Param("reason") String reason,
                         @Param("now") Instant now);

    /**
     * Deletes tokens that expired long enough ago to be uninteresting.
     *
     * <p>Kept for 30 days past expiry so a replay investigation can still see the lineage; after that the
     * row explains nothing that the session row does not.
     */
    @Modifying
    @Query("DELETE FROM RefreshTokenEntity t WHERE t.expiresAt < :before")
    int deleteExpiredBefore(@Param("before") Instant before);
}
