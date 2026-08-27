package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.MfaChallengeEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface MfaChallengeRepository extends JpaRepository<MfaChallengeEntity, UUID> {

    Optional<MfaChallengeEntity> findByTicketHash(byte[] ticketHash);

    /** Invalidates earlier tickets when a new login begins, so only the newest is redeemable. */
    @Modifying
    @Query("""
            UPDATE MfaChallengeEntity c
               SET c.consumedAt = :now
             WHERE c.userId = :userId
               AND c.consumedAt IS NULL
            """)
    int supersedeForUser(@Param("userId") UUID userId, @Param("now") Instant now);

    /**
     * Charges one guess against a pending MFA login.
     *
     * <p>Targeted native update for the same reason as the OTP counterpart: it runs in its own
     * transaction so the charge survives the rejection that follows it.
     */
    @Modifying
    @Query(value = "UPDATE auth_mfa_challenge SET attempts = attempts + 1 WHERE id = :id",
            nativeQuery = true)
    int incrementAttempts(@Param("id") UUID id);

    @Modifying
    @Query(value = "UPDATE auth_mfa_challenge SET consumed_at = :now WHERE id = :id "
            + "AND consumed_at IS NULL", nativeQuery = true)
    int markConsumed(@Param("id") UUID id, @Param("now") Instant now);

    @Modifying
    @Query("DELETE FROM MfaChallengeEntity c WHERE c.expiresAt < :before")
    int deleteExpiredBefore(@Param("before") Instant before);
}
