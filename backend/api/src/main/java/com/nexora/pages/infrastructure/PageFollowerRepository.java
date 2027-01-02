package com.nexora.pages.infrastructure;

import com.nexora.pages.domain.PageFollowerEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface PageFollowerRepository
        extends JpaRepository<PageFollowerEntity, PageFollowerEntity.Key> {

    @Query("SELECT f FROM PageFollowerEntity f WHERE f.pageId = :pageId AND f.userId = :userId")
    Optional<PageFollowerEntity> find(@Param("pageId") UUID pageId, @Param("userId") UUID userId);

    /** Atomic desired-state edge; only the transaction inserting the row adjusts the count. */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            INSERT INTO pages_follower (page_id, user_id, created_at)
            VALUES (:pageId, :userId, :now)
            ON CONFLICT (page_id, user_id) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("pageId") UUID pageId, @Param("userId") UUID userId, @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = "DELETE FROM pages_follower WHERE page_id = :pageId AND user_id = :userId", nativeQuery = true)
    int deleteOwn(@Param("pageId") UUID pageId, @Param("userId") UUID userId);

    @Query("SELECT COUNT(f) FROM PageFollowerEntity f WHERE f.pageId = :pageId")
    long countByPage(@Param("pageId") UUID pageId);

    @Query("SELECT COUNT(f) FROM PageFollowerEntity f "
            + "WHERE f.pageId = :pageId AND f.createdAt >= :from AND f.createdAt < :to")
    long countGained(@Param("pageId") UUID pageId, @Param("from") Instant from, @Param("to") Instant to);

    /**
     * Which of these pages the viewer follows. One query for a discovery page.
     *
     * <p>The reason a page card can show a follow state without a query per card.
     */
    @Query("SELECT f.pageId FROM PageFollowerEntity f "
            + "WHERE f.userId = :userId AND f.pageId IN :pageIds")
    List<UUID> findFollowedAmong(@Param("userId") UUID userId,
                                 @Param("pageIds") Collection<UUID> pageIds);

    /** Stored count and current viewer edge from the same database statement, including zero-follow pages. */
    interface FollowSnapshot {
        UUID getPageId();
        int getFollowerCount();
        boolean getViewerFollows();
    }

    @Query(value = """
            SELECT p.id AS "pageId", p.follower_count AS "followerCount",
                   (f.user_id IS NOT NULL) AS "viewerFollows"
              FROM pages_page p
              LEFT JOIN pages_follower f ON f.page_id=p.id AND f.user_id=:userId
             WHERE p.id IN (:pageIds)
            """, nativeQuery = true)
    List<FollowSnapshot> findFollowSnapshots(@Param("userId") UUID userId,
                                             @Param("pageIds") Collection<UUID> pageIds);

    /** Pages the account follows, newest first. */
    @Query("SELECT f FROM PageFollowerEntity f WHERE f.userId = :userId ORDER BY f.createdAt DESC")
    List<PageFollowerEntity> findByUser(@Param("userId") UUID userId, Limit limit);

    /** Stable scalar membership order for the caller's own list; projection rechecks the current edge. */
    @Query("""
            SELECT f.pageId AS pageId, f.createdAt AS createdAt FROM PageFollowerEntity f
             WHERE f.userId = :userId
             ORDER BY f.createdAt DESC, f.pageId DESC
            """)
    List<OwnPageEdge> findOwnPageFirst(@Param("userId") UUID userId, Limit limit);

    @Query(value = """
            SELECT page_id AS "pageId", created_at AS "createdAt" FROM pages_follower
             WHERE user_id = :userId AND (created_at, page_id) < (:before, :beforePageId)
             ORDER BY created_at DESC, page_id DESC
            """, nativeQuery = true)
    List<OwnPageEdge> findOwnPageAfter(@Param("userId") UUID userId, @Param("before") Instant before,
                                       @Param("beforePageId") UUID beforePageId, Limit limit);

    /**
     * Follower ids for fan-out, keyset-paged by user id.
     *
     * <p>Paged by id rather than by {@code created_at}, because a fan-out has to visit every follower exactly
     * once and {@code created_at} is not unique — two people who followed in the same millisecond would let a
     * page boundary drop one, which for a fan-out means a follower who silently receives nothing.
     */
    @Query("SELECT f.userId FROM PageFollowerEntity f WHERE f.pageId = :pageId ORDER BY f.userId ASC")
    List<UUID> findFollowerIdsFirstPage(@Param("pageId") UUID pageId, Limit limit);

    @Query("SELECT f.userId FROM PageFollowerEntity f "
            + "WHERE f.pageId = :pageId AND f.userId > :afterUserId ORDER BY f.userId ASC")
    List<UUID> findFollowerIdsAfter(@Param("pageId") UUID pageId,
                                    @Param("afterUserId") UUID afterUserId,
                                    Limit limit);

    default List<UUID> findFollowerIds(UUID pageId, UUID afterUserId, Limit limit) {
        return afterUserId == null
                ? findFollowerIdsFirstPage(pageId, limit)
                : findFollowerIdsAfter(pageId, afterUserId, limit);
    }
}
