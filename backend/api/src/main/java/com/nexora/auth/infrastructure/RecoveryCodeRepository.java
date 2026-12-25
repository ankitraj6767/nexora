package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.RecoveryCodeEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Optional;
import java.time.Instant;
import java.util.UUID;

@Repository
public interface RecoveryCodeRepository extends JpaRepository<RecoveryCodeEntity, UUID> {

    /**
     * Finds an unused code by digest, scoped to the account.
     *
     * <p>The {@code userId} predicate matters even though {@code code_hash} is globally unique: without
     * it, a code belonging to <em>another</em> account would authenticate this one.
     */
    @Query("""
            SELECT c FROM RecoveryCodeEntity c
             WHERE c.userId = :userId
               AND c.codeHash = :codeHash
               AND c.usedAt IS NULL
            """)
    Optional<RecoveryCodeEntity> findUnused(@Param("userId") UUID userId,
                                           @Param("codeHash") byte[] codeHash);

    /** Single-use claim scoped to the owner, in the factor's session/step-up transaction. */
    @Modifying
    @Query("""
            UPDATE RecoveryCodeEntity c SET c.usedAt = :now
             WHERE c.id = :id AND c.userId = :userId AND c.usedAt IS NULL
            """)
    int claimUnused(@Param("id") UUID id, @Param("userId") UUID userId, @Param("now") Instant now);

    @Query("SELECT COUNT(c) FROM RecoveryCodeEntity c WHERE c.userId = :userId AND c.usedAt IS NULL")
    long countUnused(@Param("userId") UUID userId);

    void deleteByUserId(UUID userId);
}
