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
     * Read the newest challenge, then decide whether it is open. Never fall back to an older
     * row when the newest has been consumed, expired or exhausted (including overlapping resends).
     */
    @Query("""
            SELECT c FROM OtpChallengeEntity c
             WHERE c.destinationHash = :destinationHash
               AND c.purpose = :purpose
             ORDER BY c.createdAt DESC, c.id DESC
            """)
    List<OtpChallengeEntity> findNewestFirst(@Param("destinationHash") byte[] destinationHash,
                                            @Param("purpose") String purpose,
                                            Limit limit);

    /** The newest challenge, only if it is still open. */
    default Optional<OtpChallengeEntity> findNewestOpen(byte[] destinationHash, String purpose, Instant now) {
        return findNewestFirst(destinationHash, purpose, Limit.of(1)).stream().findFirst()
                .filter(challenge -> challenge.isOpen(now));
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

    /** Revoke pending account-recovery codes when the account's security credentials change. */
    @Modifying
    @Query("""
            UPDATE OtpChallengeEntity c SET c.consumedAt = :now
             WHERE c.userId = :userId AND c.purpose = 'ACCOUNT_RECOVERY'
               AND c.consumedAt IS NULL
            """)
    int invalidateAccountRecovery(@Param("userId") UUID userId, @Param("now") Instant now);

    /**
     * Charges one guess.
     *
     * <p>A targeted increment rather than an entity save, so that it can run in its own transaction
     * (see {@code AttemptLedger}) without a lock conflict and without an already-loaded entity writing a
     * stale count back over it. Native SQL because the column is {@code smallint} and JPQL arithmetic on
     * a {@code short} widens in ways that differ between providers.
     */
    @Modifying
    @Query(value = """
            UPDATE auth_otp_challenge AS c
               SET attempts = c.attempts + 1
             WHERE c.id = :id AND c.consumed_at IS NULL
               AND c.expires_at > :now AND c.attempts < c.max_attempts
               AND NOT EXISTS (
                   SELECT 1 FROM auth_otp_challenge AS newer
                    WHERE newer.destination_hash = c.destination_hash AND newer.purpose = c.purpose
                      AND (newer.created_at, newer.id) > (c.created_at, c.id)
               )
            """, nativeQuery = true)
    int incrementAttempts(@Param("id") UUID id, @Param("now") Instant now);

    /**
     * Conditional single-use claim after a charged, correct attempt. The last allowed attempt may
     * succeed; a superseded, expired or already-consumed challenge cannot.
     */
    @Modifying
    @Query(value = """
            UPDATE auth_otp_challenge AS c
               SET consumed_at = :now
             WHERE c.id = :id AND c.consumed_at IS NULL
               AND c.expires_at > :now AND c.attempts > 0 AND c.attempts <= c.max_attempts
               AND NOT EXISTS (
                   SELECT 1 FROM auth_otp_challenge AS newer
                    WHERE newer.destination_hash = c.destination_hash AND newer.purpose = c.purpose
                      AND (newer.created_at, newer.id) > (c.created_at, c.id)
               )
            """, nativeQuery = true)
    int markConsumed(@Param("id") UUID id, @Param("now") Instant now);

    @Modifying
    @Query("DELETE FROM OtpChallengeEntity c WHERE c.expiresAt < :before")
    int deleteExpiredBefore(@Param("before") Instant before);
}
