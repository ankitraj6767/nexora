package com.nexora.socialgraph.infrastructure;

import com.nexora.socialgraph.domain.MuteEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface MuteRepository extends JpaRepository<MuteEntity, UUID> {

    /**
     * Which of {@code candidates} the viewer has muted, honouring expiry.
     *
     * <p>Expiry is filtered in the query rather than by a cleanup job, so a mute that has lapsed stops
     * applying immediately and correctness does not depend on a job having run.
     */
    @Query("""
            SELECT m.mutedId FROM MuteEntity m
             WHERE m.muterId = :muterId
               AND m.mutedId IN :candidates
               AND (m.expiresAt IS NULL OR m.expiresAt > :now)
            """)
    List<UUID> findMutedAmong(@Param("muterId") UUID muterId,
                              @Param("candidates") Collection<UUID> candidates,
                              @Param("now") Instant now);

    @Query("""
            SELECT m FROM MuteEntity m
             WHERE m.muterId = :muterId
               AND (m.expiresAt IS NULL OR m.expiresAt > :now)
             ORDER BY m.createdAt DESC
            """)
    List<MuteEntity> findActiveByMuter(@Param("muterId") UUID muterId, @Param("now") Instant now);

    /** Active keyword mutes, for the content filter. */
    @Query("""
            SELECT m.keyword FROM MuteEntity m
             WHERE m.muterId = :muterId
               AND m.keyword IS NOT NULL
               AND (m.expiresAt IS NULL OR m.expiresAt > :now)
            """)
    List<String> findActiveKeywords(@Param("muterId") UUID muterId, @Param("now") Instant now);

    /**
     * Active keyword mutes that apply to one surface, capped.
     *
     * <p>{@code ALL} applies everywhere; {@code FEED} to content surfaces (feed and comment threads);
     * {@code NOTIFICATIONS} to notifications. The cap is the matcher's cost bound, applied at the source.
     */
    @Query("""
            SELECT m.keyword FROM MuteEntity m
             WHERE m.muterId = :muterId
               AND m.keyword IS NOT NULL
               AND m.scope IN :scopes
               AND (m.expiresAt IS NULL OR m.expiresAt > :now)
             ORDER BY m.createdAt DESC
            """)
    List<String> findActiveKeywordsIn(@Param("muterId") UUID muterId,
                                      @Param("scopes") Collection<String> scopes,
                                      @Param("now") Instant now,
                                      org.springframework.data.domain.Limit limit);

    @Query("""
            SELECT COUNT(m) FROM MuteEntity m
             WHERE m.muterId = :muterId AND m.keyword IS NOT NULL
               AND (m.expiresAt IS NULL OR m.expiresAt > :now)
            """)
    long countActiveKeywords(@Param("muterId") UUID muterId, @Param("now") Instant now);

    @Modifying
    @Query("DELETE FROM MuteEntity m WHERE m.muterId = :muterId AND m.mutedId = :mutedId")
    int deleteUserMute(@Param("muterId") UUID muterId, @Param("mutedId") UUID mutedId);

    @Modifying
    @Query("DELETE FROM MuteEntity m WHERE m.muterId = :muterId AND m.keyword = :keyword")
    int deleteKeywordMute(@Param("muterId") UUID muterId, @Param("keyword") String keyword);
}
