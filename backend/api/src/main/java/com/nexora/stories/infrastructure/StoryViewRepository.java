package com.nexora.stories.infrastructure;

import com.nexora.stories.domain.StoryViewEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Who watched what.
 *
 * <p>The most write-heavy table in the module and the most sensitive read in it, which is why the only list
 * method here is keyed by story and is reached exclusively from the author's own endpoint.
 */
@Repository
public interface StoryViewRepository extends JpaRepository<StoryViewEntity, StoryViewEntity.Key> {

    @Query("SELECT v FROM StoryViewEntity v WHERE v.storyId = :storyId AND v.viewerId = :viewerId")
    Optional<StoryViewEntity> find(@Param("storyId") UUID storyId, @Param("viewerId") UUID viewerId);

    /**
     * A first watch owns the timestamp; a later or concurrent completed watch only upgrades completion.
     * No constraint error or duplicate count for the same viewer.
     */
    @Modifying(flushAutomatically = true)
    @Query(value = """
            INSERT INTO stories_view (story_id, viewer_id, completed, viewed_at)
            VALUES (:storyId, :viewerId, :completed, :now)
            ON CONFLICT (story_id, viewer_id) DO UPDATE SET completed = true
             WHERE EXCLUDED.completed AND NOT stories_view.completed
            """, nativeQuery = true)
    int upsertWatch(@Param("storyId") UUID storyId, @Param("viewerId") UUID viewerId,
                    @Param("completed") boolean completed, @Param("now") Instant now);

    /**
     * The viewer list, newest watch first.
     *
     * <p>Newest first because the author checks back repeatedly and wants what changed since last time. The
     * story frames themselves are oldest-first, which is the opposite; both orderings are what their surface
     * needs rather than a consistency slip.
     */
    @Query("""
            SELECT v FROM StoryViewEntity v
             WHERE v.storyId = :storyId
             ORDER BY v.viewedAt DESC, v.viewerId DESC
            """)
    List<StoryViewEntity> findViewersFirstPage(@Param("storyId") UUID storyId, Limit limit);

    @Query("""
            SELECT v FROM StoryViewEntity v
             WHERE v.storyId = :storyId
               AND (v.viewedAt < :before OR (v.viewedAt = :before AND v.viewerId < :beforeViewerId))
             ORDER BY v.viewedAt DESC, v.viewerId DESC
            """)
    List<StoryViewEntity> findViewersAfter(@Param("storyId") UUID storyId,
                                           @Param("before") Instant before,
                                           @Param("beforeViewerId") UUID beforeViewerId,
                                           Limit limit);

    default List<StoryViewEntity> findViewers(UUID storyId, Instant before, UUID beforeViewerId,
                                              Limit limit) {
        return before == null || beforeViewerId == null
                ? findViewersFirstPage(storyId, limit)
                : findViewersAfter(storyId, before, beforeViewerId, limit);
    }

    /**
     * Which of these stories the viewer has already watched. One query for a whole tray.
     *
     * <p>The reason the tray can show unwatched rings without a query per story. A per-story check would be
     * thirty round trips on the home screen, which is where it would be quietly removed instead.
     */
    @Query("""
            SELECT v.storyId FROM StoryViewEntity v
             WHERE v.viewerId = :viewerId AND v.storyId IN :storyIds
            """)
    List<UUID> findWatchedAmong(@Param("viewerId") UUID viewerId,
                                @Param("storyIds") Collection<UUID> storyIds);

    @Query("SELECT COUNT(v) FROM StoryViewEntity v WHERE v.storyId = :storyId")
    long countByStory(@Param("storyId") UUID storyId);

    /**
     * The stories by {@code authorId} that {@code viewerId} has a view row on, so their counts can be recounted
     * after {@link #deleteViewsOfAuthorBy}. Uses {@code stories_view_viewer_idx}.
     */
    @Query(value = """
            SELECT DISTINCT v.story_id FROM stories_view v
              JOIN stories_story s ON s.id = v.story_id
             WHERE v.viewer_id = :viewerId AND s.author_id = :authorId
            """, nativeQuery = true)
    List<UUID> findStoriesOfAuthorViewedBy(@Param("authorId") UUID authorId, @Param("viewerId") UUID viewerId);

    /**
     * Removes every view {@code viewerId} has of a story by {@code authorId} — the block eviction
     * ({@code StoryBlockPurgeHandler}), called once per direction. Idempotent: a second call deletes nothing.
     */
    @org.springframework.data.jpa.repository.Modifying
    @Query(value = """
            DELETE FROM stories_view v
             USING stories_story s
             WHERE s.id = v.story_id AND v.viewer_id = :viewerId AND s.author_id = :authorId
            """, nativeQuery = true)
    int deleteViewsOfAuthorBy(@Param("authorId") UUID authorId, @Param("viewerId") UUID viewerId);
}
