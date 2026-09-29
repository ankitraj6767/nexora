package com.nexora.stories.infrastructure;

import com.nexora.stories.domain.StoryHighlightItemEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

/** Stories in highlights. */
@Repository
public interface StoryHighlightItemRepository
        extends JpaRepository<StoryHighlightItemEntity, StoryHighlightItemEntity.Key> {

    /** One highlight's items, in viewing order. */
    @Query("""
            SELECT i FROM StoryHighlightItemEntity i
             WHERE i.highlightId = :highlightId
             ORDER BY i.position ASC, i.storyId ASC
            """)
    List<StoryHighlightItemEntity> findByHighlight(@Param("highlightId") UUID highlightId);

    /** Items for several highlights at once, for the profile row. One query whatever the row length. */
    @Query("""
            SELECT i FROM StoryHighlightItemEntity i
             WHERE i.highlightId IN :highlightIds
             ORDER BY i.highlightId ASC, i.position ASC, i.storyId ASC
            """)
    List<StoryHighlightItemEntity> findByHighlights(@Param("highlightIds") Collection<UUID> highlightIds);

    @Query("SELECT COUNT(i) FROM StoryHighlightItemEntity i WHERE i.highlightId = :highlightId")
    long countByHighlight(@Param("highlightId") UUID highlightId);

    /**
     * Which of these stories are in at least one highlight.
     *
     * <p>The archive worker's question: a highlighted story keeps its media past the author window.
     */
    @Query("SELECT DISTINCT i.storyId FROM StoryHighlightItemEntity i WHERE i.storyId IN :storyIds")
    List<UUID> findHighlightedAmong(@Param("storyIds") Collection<UUID> storyIds);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM StoryHighlightItemEntity i WHERE i.highlightId = :highlightId")
    int deleteByHighlight(@Param("highlightId") UUID highlightId);
}
