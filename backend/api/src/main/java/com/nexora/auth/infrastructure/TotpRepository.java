package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.TotpEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.UUID;
import java.time.Instant;

@Repository
public interface TotpRepository extends JpaRepository<TotpEntity, UUID> {

    /** Confirm only the same unconfirmed seed just checked by the caller. */
    @Modifying
    @Query("""
            UPDATE TotpEntity t SET t.confirmedAt = :now, t.lastUsedAt = :acceptedStep
             WHERE t.userId = :userId AND t.confirmedAt IS NULL AND t.secretEncrypted = :secret
            """)
    int claimConfirmation(@Param("userId") UUID userId, @Param("secret") byte[] secret,
                          @Param("now") Instant now, @Param("acceptedStep") Instant acceptedStep);

    /**
     * Claim the actual verified time step atomically. Older/equal steps, a removed/replaced seed, or
     * a concurrent acceptance must never count as another factor proof.
     */
    @Modifying
    @Query("""
            UPDATE TotpEntity t SET t.lastUsedAt = :acceptedStep
             WHERE t.userId = :userId AND t.confirmedAt = :confirmedAt AND t.secretEncrypted = :secret
               AND (t.lastUsedAt IS NULL OR t.lastUsedAt < :acceptedStep)
            """)
    int claimStep(@Param("userId") UUID userId, @Param("confirmedAt") Instant confirmedAt,
                  @Param("secret") byte[] secret, @Param("acceptedStep") Instant acceptedStep);

    /**
     * Whether the account has a <b>confirmed</b> TOTP factor.
     *
     * <p>The {@code confirmedAt} filter is the whole query. An unconfirmed row is an abandoned enrolment
     * and must not make login demand a code the user cannot produce.
     */
    @Query("""
            SELECT COUNT(t) > 0 FROM TotpEntity t
             WHERE t.userId = :userId AND t.confirmedAt IS NOT NULL
            """)
    boolean hasConfirmedTotp(@Param("userId") UUID userId);
}
