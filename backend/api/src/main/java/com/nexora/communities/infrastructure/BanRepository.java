package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.BanEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface BanRepository extends JpaRepository<BanEntity, BanEntity.Key> {

    /**
     * Any ban row for the pair, expired or not.
     *
     * <p>The caller must ask {@link BanEntity#isActive(Instant)}. A row's existence is not the answer, because a
     * lapsed ban is not a ban — and the primary key is the pair, so re-banning somebody updates this row rather
     * than inserting a second one.
     */
    @Query("SELECT b FROM BanEntity b WHERE b.communityId = :communityId AND b.userId = :userId")
    Optional<BanEntity> findAny(@Param("communityId") UUID communityId, @Param("userId") UUID userId);

    /**
     * Whether a ban is in force right now.
     *
     * <p>{@code :now} is a parameter rather than {@code CURRENT_TIMESTAMP} so the check uses the same injected
     * {@link java.time.Clock} as the rest of the request. Two sources of "now" in one decision is how a test
     * passes with a fixed clock while production disagrees by a few seconds — and here that few seconds is the
     * difference between a ban applying and not.
     */
    @Query("""
            SELECT COUNT(b) > 0 FROM BanEntity b
             WHERE b.communityId = :communityId AND b.userId = :userId
               AND (b.expiresAt IS NULL OR b.expiresAt > :now)
            """)
    boolean isBanned(@Param("communityId") UUID communityId, @Param("userId") UUID userId,
                     @Param("now") Instant now);

    /**
     * Which of these accounts are banned from the community. One query.
     *
     * <p>Used to strip a candidate list — an invite batch, a roster import — before acting on it, rather than
     * asking per account.
     */
    @Query("""
            SELECT b.userId FROM BanEntity b
             WHERE b.communityId = :communityId AND b.userId IN :userIds
               AND (b.expiresAt IS NULL OR b.expiresAt > :now)
            """)
    List<UUID> findBannedAmong(@Param("communityId") UUID communityId,
                               @Param("userIds") java.util.Collection<UUID> userIds,
                               @Param("now") Instant now);

    // ------------------------------------------------------------------ the moderator list
    //
    // Includes lapsed bans, newest first. A moderator deciding what to do about somebody needs to see that
    // they were banned before and that it expired — a list of only current bans hides the repeat pattern,
    // which is usually the most relevant fact.

    @Query("""
            SELECT b FROM BanEntity b
             WHERE b.communityId = :communityId
             ORDER BY b.createdAt DESC, b.userId DESC
            """)
    List<BanEntity> findAllForCommunityFirstPage(@Param("communityId") UUID communityId, Limit limit);

    @Query("""
            SELECT b FROM BanEntity b
             WHERE b.communityId = :communityId
               AND (b.createdAt < :before OR (b.createdAt = :before AND b.userId < :beforeUserId))
             ORDER BY b.createdAt DESC, b.userId DESC
            """)
    List<BanEntity> findAllForCommunityAfter(@Param("communityId") UUID communityId,
                                             @Param("before") Instant before,
                                             @Param("beforeUserId") UUID beforeUserId,
                                             Limit limit);

    default List<BanEntity> findAllForCommunity(UUID communityId, Instant before, UUID beforeUserId,
                                                Limit limit) {
        return before == null || beforeUserId == null
                ? findAllForCommunityFirstPage(communityId, limit)
                : findAllForCommunityAfter(communityId, before, beforeUserId, limit);
    }

    /** Bans against an account, across every community. The erasure path. */
    @Query("SELECT b FROM BanEntity b WHERE b.userId = :userId")
    List<BanEntity> findAllAgainstUser(@Param("userId") UUID userId);

    /** Bans this account issued, across every community. Read by erasure to report a retention. */
    @Query("SELECT COUNT(b) FROM BanEntity b WHERE b.bannedBy = :userId")
    long countIssuedBy(@Param("userId") UUID userId);
}
