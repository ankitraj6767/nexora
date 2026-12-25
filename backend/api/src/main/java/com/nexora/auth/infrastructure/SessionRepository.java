package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.SessionEntity;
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
public interface SessionRepository extends JpaRepository<SessionEntity, UUID> {

    /**
     * The live-session lookup on the authenticated request path.
     *
     * <p>Matches on both id and user id. The user id comes from the same verified token as the session
     * id, so a mismatch would mean a forged pairing — checking both costs nothing and closes it.
     */
    @Query("""
            SELECT s FROM SessionEntity s
             WHERE s.id = :sessionId
               AND s.userId = :userId
               AND s.revokedAt IS NULL
            """)
    Optional<SessionEntity> findLive(@Param("sessionId") UUID sessionId,
                                     @Param("userId") UUID userId);

    /** Persist a successful factor only for the authenticated, still-live session. */
    @Modifying
    @Query(value = """
            UPDATE auth_session
               SET last_step_up_at = GREATEST(last_step_up_at, :now),
                   auth_methods = CASE WHEN :method = ANY(auth_methods)
                       THEN auth_methods ELSE array_append(auth_methods, CAST(:method AS varchar)) END
             WHERE id = :sessionId AND user_id = :userId AND revoked_at IS NULL
            """, nativeQuery = true)
    int recordStepUpIfLive(@Param("sessionId") UUID sessionId,
                           @Param("userId") UUID userId,
                           @Param("method") String method,
                           @Param("now") Instant now);

    /** The "your devices" list. Live sessions, most recently seen first. */
    @Query("""
            SELECT s FROM SessionEntity s
             WHERE s.userId = :userId AND s.revokedAt IS NULL
             ORDER BY s.lastSeenAt DESC
            """)
    List<SessionEntity> findLiveByUserId(@Param("userId") UUID userId);

    /**
     * Revokes every session for an account except one.
     *
     * <p>Used on password change: the session that performed the change stays, everything else is
     * ended. Keeping the current session is deliberate — signing someone out of the device they are
     * actively using, immediately after they did the right thing, teaches them not to.
     */
    @Modifying
    @Query("""
            UPDATE SessionEntity s
               SET s.revokedAt = :now, s.revokeReason = :reason
             WHERE s.userId = :userId
               AND s.revokedAt IS NULL
               AND (:exceptSessionId IS NULL OR s.id <> :exceptSessionId)
            """)
    int revokeAllForUser(@Param("userId") UUID userId,
                         @Param("exceptSessionId") UUID exceptSessionId,
                         @Param("reason") String reason,
                         @Param("now") Instant now);

    @Query("SELECT COUNT(s) FROM SessionEntity s WHERE s.userId = :userId AND s.revokedAt IS NULL")
    long countLiveByUserId(@Param("userId") UUID userId);

    /**
     * Revokes exactly one session by id.
     *
     * <p>A targeted update rather than load-mutate-save, so it can run in its own transaction when the
     * caller is about to throw ({@code AttemptLedger}).
     */
    @Modifying
    @Query("""
            UPDATE SessionEntity s
               SET s.revokedAt = :now, s.revokeReason = :reason
             WHERE s.id = :sessionId
               AND s.revokedAt IS NULL
            """)
    int revokeById(@Param("sessionId") UUID sessionId,
                                @Param("reason") String reason,
                                @Param("now") Instant now);

    /**
     * Reaps revoked sessions past their retention window.
     *
     * <p>90 days, because that is the window in which an account-takeover investigation is still
     * plausible. Beyond it the row is a liability with no investigative value.
     */
    @Modifying
    @Query("DELETE FROM SessionEntity s WHERE s.revokedAt IS NOT NULL AND s.revokedAt < :before")
    int deleteRevokedBefore(@Param("before") Instant before);
}
