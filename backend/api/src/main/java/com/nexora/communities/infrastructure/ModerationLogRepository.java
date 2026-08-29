package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.ModerationLogEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface ModerationLogRepository extends JpaRepository<ModerationLogEntity, UUID> {

    // Newest first, matching communities_moderation_log_community_idx (community_id, created_at DESC).
    // Split first-page / next-page for the untyped-null reason documented on CommunityRepository.

    @Query("""
            SELECT l FROM ModerationLogEntity l
             WHERE l.communityId = :communityId
             ORDER BY l.createdAt DESC, l.id DESC
            """)
    List<ModerationLogEntity> findForCommunityFirstPage(@Param("communityId") UUID communityId,
                                                        Limit limit);

    @Query("""
            SELECT l FROM ModerationLogEntity l
             WHERE l.communityId = :communityId
               AND (l.createdAt < :before OR (l.createdAt = :before AND l.id < :beforeId))
             ORDER BY l.createdAt DESC, l.id DESC
            """)
    List<ModerationLogEntity> findForCommunityAfter(@Param("communityId") UUID communityId,
                                                    @Param("before") Instant before,
                                                    @Param("beforeId") UUID beforeId,
                                                    Limit limit);

    default List<ModerationLogEntity> findForCommunity(UUID communityId, Instant before, UUID beforeId,
                                                       Limit limit) {
        return before == null || beforeId == null
                ? findForCommunityFirstPage(communityId, limit)
                : findForCommunityAfter(communityId, before, beforeId, limit);
    }

    /**
     * Every entry naming an account, as actor or as target. The erasure path.
     *
     * <p>Both sides, because a log entry about somebody is data about them just as much as one they wrote. A
     * deletion that removed only the rows where they were the actor would leave "removed &lt;deleted account&gt;
     * for spam" in a log other people read.
     */
    @Query("SELECT l FROM ModerationLogEntity l WHERE l.actorId = :userId OR l.targetId = :userId")
    List<ModerationLogEntity> findAllInvolving(@Param("userId") UUID userId);
}
