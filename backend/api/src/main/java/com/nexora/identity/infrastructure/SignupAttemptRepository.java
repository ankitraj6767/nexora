package com.nexora.identity.infrastructure;

import com.nexora.identity.domain.SignupAttemptEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.UUID;

@Repository
public interface SignupAttemptRepository extends JpaRepository<SignupAttemptEntity, UUID> {

    /**
     * Attempts from one device in a window, whatever the outcome.
     *
     * <p>Counting refusals as well as successes is the point: an attacker cycling addresses produces a
     * burst of {@code DUPLICATE} and {@code REFUSED} rows and almost no {@code CREATED} ones, so a
     * success-only count would see nothing.
     */
    @Query("""
            SELECT COUNT(a) FROM SignupAttemptEntity a
             WHERE a.deviceIdHash = :deviceIdHash
               AND a.createdAt > :since
            """)
    long countByDeviceSince(@Param("deviceIdHash") byte[] deviceIdHash,
                            @Param("since") Instant since);

    /** Attempts carrying one client fingerprint in a window. Same reasoning as {@link #countByDeviceSince}. */
    @Query("""
            SELECT COUNT(a) FROM SignupAttemptEntity a
             WHERE a.clientFingerprint = :fingerprint
               AND a.createdAt > :since
            """)
    long countByFingerprintSince(@Param("fingerprint") String fingerprint, @Param("since") Instant since);

    /**
     * Attempts whose address starts with a network prefix ({@code "10.1.2."} for a /24, {@code "2001:db8:1:"} for a
     * /48 in the servlet container's uncompressed form) in a window.
     *
     * <p>A text prefix rather than an {@code inet} cast on purpose: this runs inside the signup transaction, and a
     * cast that failed on one malformed row would abort the transaction and fail the signup it is observing.
     */
    @Query("""
            SELECT COUNT(a) FROM SignupAttemptEntity a
             WHERE a.ipAddress LIKE :prefix
               AND a.createdAt > :since
            """)
    long countByNetworkPrefixSince(@Param("prefix") String prefixPattern, @Param("since") Instant since);
}
