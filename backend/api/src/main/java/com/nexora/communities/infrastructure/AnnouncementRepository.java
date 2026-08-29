package com.nexora.communities.infrastructure;

import com.nexora.communities.domain.AnnouncementEntity;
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
public interface AnnouncementRepository extends JpaRepository<AnnouncementEntity, UUID> {

    // Newest first, matching communities_announcement_community_idx (community_id, created_at DESC).
    // Split first-page / next-page for the untyped-null reason documented on CommunityRepository.

    @Query("""
            SELECT a FROM AnnouncementEntity a
             WHERE a.communityId = :communityId
             ORDER BY a.createdAt DESC, a.id DESC
            """)
    List<AnnouncementEntity> findForCommunityFirstPage(@Param("communityId") UUID communityId,
                                                       Limit limit);

    @Query("""
            SELECT a FROM AnnouncementEntity a
             WHERE a.communityId = :communityId
               AND (a.createdAt < :before OR (a.createdAt = :before AND a.id < :beforeId))
             ORDER BY a.createdAt DESC, a.id DESC
            """)
    List<AnnouncementEntity> findForCommunityAfter(@Param("communityId") UUID communityId,
                                                   @Param("before") Instant before,
                                                   @Param("beforeId") UUID beforeId,
                                                   Limit limit);

    default List<AnnouncementEntity> findForCommunity(UUID communityId, Instant before, UUID beforeId,
                                                      Limit limit) {
        return before == null || beforeId == null
                ? findForCommunityFirstPage(communityId, limit)
                : findForCommunityAfter(communityId, before, beforeId, limit);
    }

    /**
     * Loads one announcement while proving it belongs to the community in the path.
     *
     * <p>Same reason as {@code RuleRepository.findInCommunity}: without the scope in the lookup, a moderator of
     * one community can act on another community's row and the permission check will not notice, because they do
     * hold the permission — just not here.
     */
    @Query("SELECT a FROM AnnouncementEntity a WHERE a.id = :id AND a.communityId = :communityId")
    Optional<AnnouncementEntity> findInCommunity(@Param("communityId") UUID communityId,
                                                 @Param("id") UUID id);

    @Query("SELECT COUNT(a) FROM AnnouncementEntity a WHERE a.communityId = :communityId")
    long countForCommunity(@Param("communityId") UUID communityId);

    /** Announcements written by an account, across every community. The erasure path. */
    @Query("SELECT a FROM AnnouncementEntity a WHERE a.createdBy = :userId")
    List<AnnouncementEntity> findAllByAuthor(@Param("userId") UUID userId);
}
