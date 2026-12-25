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
               AND m.keyword IS NOT NULL
               AND (m.expiresAt IS NULL OR m.expiresAt > :now)
             ORDER BY m.createdAt DESC, m.id DESC
            """)
    List<MuteEntity> findActiveKeywordMutes(@Param("muterId") UUID muterId, @Param("now") Instant now);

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

    /**
     * The caller's active account mutes, newest first, first page.
     *
     * <h2>Keyset on {@code (created_at, muted_id)}</h2>
     * The muted id is the tiebreak for the reason {@link FollowRepository#findFollowersFirstPage} gives: it is
     * unique per muter ({@code socialgraph_mute_user_unique}) and it is already in the response, so the client's
     * cursor is {@code (since, userId)} of the last row. Served by {@code socialgraph_mute_user_keyset_idx}
     * (V1059). Expiry is a filter on the same scan, so a lapsed mute stops being listed at the moment it stops
     * applying, without a cleanup job.
     *
     * <p>Split from the next-page form for the untyped-null reason on
     * {@link FollowRepository#findPendingFollowersFirstPage}.
     */
    @Query(value = """
            SELECT * FROM socialgraph_mute m
             WHERE m.muter_id = :muterId AND m.muted_id IS NOT NULL
               AND (m.expires_at IS NULL OR m.expires_at > :now)
             ORDER BY m.created_at DESC, m.muted_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<MuteEntity> findUserMutesFirstPage(@Param("muterId") UUID muterId,
                                            @Param("now") Instant now,
                                            @Param("max") int max);

    @Query(value = """
            SELECT * FROM socialgraph_mute m
             WHERE m.muter_id = :muterId AND m.muted_id IS NOT NULL
               AND (m.expires_at IS NULL OR m.expires_at > :now)
               AND (m.created_at, m.muted_id) < (:before, :beforeId)
             ORDER BY m.created_at DESC, m.muted_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<MuteEntity> findUserMutesBefore(@Param("muterId") UUID muterId,
                                         @Param("now") Instant now,
                                         @Param("before") Instant before,
                                         @Param("beforeId") UUID beforeId,
                                         @Param("max") int max);

    /** Account mutes, dispatching on the cursor. Same contract as {@link FollowRepository#findFollowers}. */
    default List<MuteEntity> findUserMutes(UUID muterId, Instant now, Instant before, UUID beforeId, int max) {
        return before == null
                ? findUserMutesFirstPage(muterId, now, max)
                : findUserMutesBefore(muterId, now, before, GraphKeyset.idOrLowest(beforeId), max);
    }

    @Modifying
    @Query("DELETE FROM MuteEntity m WHERE m.muterId = :muterId AND m.mutedId = :mutedId")
    int deleteUserMute(@Param("muterId") UUID muterId, @Param("mutedId") UUID mutedId);

    @Modifying
    @Query("DELETE FROM MuteEntity m WHERE m.muterId = :muterId AND m.keyword = :keyword")
    int deleteKeywordMute(@Param("muterId") UUID muterId, @Param("keyword") String keyword);
}
