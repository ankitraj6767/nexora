package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.OtpChallengeEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface OtpChallengeRepository extends JpaRepository<OtpChallengeEntity, UUID> {

    /**
     * The newest open challenge for a destination and purpose.
     *
     * <p>Newest wins. Requesting a fresh code must invalidate the previous one — otherwise every resend
     * widens the guess budget instead of replacing it, and "send me another" becomes an attack.
     */
    @Query("""
            SELECT c FROM OtpChallengeEntity c
             WHERE c.destinationHash = :destinationHash
               AND c.purpose = :purpose
               AND c.consumedAt IS NULL
               AND c.expiresAt > :now
             ORDER BY c.createdAt DESC
            """)
    List<OtpChallengeEntity> findOpenNewestFirst(@Param("destinationHash") byte[] destinationHash,
                                                @Param("purpose") String purpose,
                                                @Param("now") Instant now,
                                                Limit limit);

    /** The newest open challenge, or empty. */
    default Optional<OtpChallengeEntity> findNewestOpen(byte[] destinationHash,
                                                        String purpose,
                                                        Instant now) {
        return findOpenNewestFirst(destinationHash, purpose, now, Limit.of(1)).stream().findFirst();
    }

    /** Invalidates earlier challenges when a new code is issued. */
    @Modifying
    @Query("""
            UPDATE OtpChallengeEntity c
               SET c.consumedAt = :now
             WHERE c.destinationHash = :destinationHash
               AND c.purpose = :purpose
               AND c.consumedAt IS NULL
            """)
    int supersede(@Param("destinationHash") byte[] destinationHash,
                  @Param("purpose") String purpose,
                  @Param("now") Instant now);

    /**
     * Charges one guess.
     *
     * <p>A targeted increment rather than an entity save, so that it can run in its own transaction
     * (see {@code AttemptLedger}) without a lock conflict and without an already-loaded entity writing a
     * stale count back over it. Native SQL because the column is {@code smallint} and JPQL arithmetic on
     * a {@code short} widens in ways that differ between providers.
     */
    @Modifying
    @Query(value = "UPDATE auth_otp_challenge SET attempts = attempts + 1 WHERE id = :id",
            nativeQuery = true)
    int incrementAttempts(@Param("id") UUID id);

    @Modifying
    @Query(value = "UPDATE auth_otp_challenge SET consumed_at = :now WHERE id = :id "
            + "AND consumed_at IS NULL", nativeQuery = true)
    int markConsumed(@Param("id") UUID id, @Param("now") Instant now);

    @Modifying
    @Query("DELETE FROM OtpChallengeEntity c WHERE c.expiresAt < :before")
    int deleteExpiredBefore(@Param("before") Instant before);
}
