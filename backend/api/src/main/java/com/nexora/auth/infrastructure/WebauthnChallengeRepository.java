package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.WebauthnChallengeEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface WebauthnChallengeRepository extends JpaRepository<WebauthnChallengeEntity, UUID> {

    /**
     * Finds an open ceremony by its challenge bytes.
     *
     * <p>Looked up by challenge rather than by an id the client sends, deliberately. The challenge is
     * the only value the authenticator actually signs over, so it is the only one that binds the
     * response to the ceremony we started; accepting a client-supplied ceremony id and then trusting
     * the challenge inside it would let a caller pair one ceremony's id with another's signature.
     */
    Optional<WebauthnChallengeEntity> findByChallengeAndConsumedAtIsNull(byte[] challenge);

    /** Closes an account's earlier ceremonies, so only the newest is completable. */
    @Modifying
    @Query("""
            UPDATE WebauthnChallengeEntity c
               SET c.consumedAt = :now
             WHERE c.userId = :userId
               AND c.ceremony = :ceremony
               AND c.consumedAt IS NULL
            """)
    int supersedeForUser(@Param("userId") UUID userId,
                         @Param("ceremony") WebauthnChallengeEntity.Ceremony ceremony,
                         @Param("now") Instant now);

    /**
     * Spends a challenge, in its own transaction.
     *
     * <p>Native and targeted for the same reason {@code MfaChallengeRepository.incrementAttempts} is:
     * the caller marks the ceremony consumed and then may throw, and a consume that rolls back with the
     * rejection is not a consume — it leaves the nonce live for unlimited retries.
     *
     * @return 1 when this call was the one that spent it, 0 when somebody else already had
     */
    @Modifying
    @Query(value = "UPDATE auth_webauthn_challenge SET consumed_at = :now "
            + "WHERE id = :id AND consumed_at IS NULL", nativeQuery = true)
    int markConsumed(@Param("id") UUID id, @Param("now") Instant now);

    @Modifying
    @Query("DELETE FROM WebauthnChallengeEntity c WHERE c.expiresAt < :before")
    int deleteExpiredBefore(@Param("before") Instant before);
}
