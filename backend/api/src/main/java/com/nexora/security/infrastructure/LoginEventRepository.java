package com.nexora.security.infrastructure;

import com.nexora.security.domain.LoginEventEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface LoginEventRepository extends JpaRepository<LoginEventEntity, UUID> {

    /** The "recent sign-ins" screen. */
    @Query("""
            SELECT e FROM LoginEventEntity e
             WHERE e.userId = :userId
             ORDER BY e.createdAt DESC
            """)
    List<LoginEventEntity> findRecentByUserId(@Param("userId") UUID userId, Limit limit);

    /**
     * Whether this device has ever authenticated successfully for this account.
     *
     * <p>Drives the new-device alert. Scoped to successes on purpose: a device that only ever failed
     * is not a device the account owner has used, and treating it as known would let an attacker
     * suppress their own alert by failing once first.
     */
    @Query("""
            SELECT COUNT(e) > 0 FROM LoginEventEntity e
             WHERE e.userId = :userId
               AND e.deviceIdHash = :deviceIdHash
               AND e.outcome = 'SUCCESS'
            """)
    boolean deviceSeenBefore(@Param("userId") UUID userId,
                             @Param("deviceIdHash") byte[] deviceIdHash);

    /**
     * Consecutive credential failures since the last success.
     *
     * <p>Implemented as "failures after the most recent success" rather than "failures in the last N
     * minutes" because progressive lockout should reset when the real owner gets in, not on a timer.
     */
    @Query("""
            SELECT COUNT(e) FROM LoginEventEntity e
             WHERE e.userId = :userId
               AND e.outcome = 'FAILED_CREDENTIALS'
               AND e.createdAt > COALESCE(
                     (SELECT MAX(s.createdAt) FROM LoginEventEntity s
                       WHERE s.userId = :userId AND s.outcome = 'SUCCESS'), :epoch)
            """)
    long countConsecutiveFailures(@Param("userId") UUID userId, @Param("epoch") Instant epoch);
}
