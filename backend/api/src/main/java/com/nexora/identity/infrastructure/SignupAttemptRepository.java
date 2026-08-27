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
}
