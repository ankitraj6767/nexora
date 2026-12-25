package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.PasswordResetEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface PasswordResetRepository extends JpaRepository<PasswordResetEntity, UUID> {

    Optional<PasswordResetEntity> findByTokenHash(byte[] tokenHash);

    /** Single-use claim in the password-write transaction; policy rejection rolls it back. */
    @Modifying
    @Query("""
            UPDATE PasswordResetEntity r SET r.usedAt = :now
             WHERE r.id = :id AND r.usedAt IS NULL AND r.expiresAt > :now
            """)
    int claimUsable(@Param("id") UUID id, @Param("now") Instant now);

    /**
     * Invalidates outstanding tokens for an account.
     *
     * <p>Called when a new reset is requested and again after a successful password change. The second
     * call matters: a reset token minted before the password changed must not still work afterwards, or a
     * thief who requested one earlier keeps a way back in.
     */
    @Modifying
    @Query("""
            UPDATE PasswordResetEntity r
               SET r.usedAt = :now
             WHERE r.userId = :userId
               AND r.usedAt IS NULL
            """)
    int invalidateOutstanding(@Param("userId") UUID userId, @Param("now") Instant now);

    @Modifying
    @Query("DELETE FROM PasswordResetEntity r WHERE r.expiresAt < :before")
    int deleteExpiredBefore(@Param("before") Instant before);
}
