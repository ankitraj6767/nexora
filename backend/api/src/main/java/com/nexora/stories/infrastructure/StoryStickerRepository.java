package com.nexora.stories.infrastructure;

import com.nexora.stories.domain.StoryStickerEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface StoryStickerRepository extends JpaRepository<StoryStickerEntity, UUID> {

    @Query("SELECT s FROM StoryStickerEntity s WHERE s.storyId = :storyId")
    List<StoryStickerEntity> findByStory(@Param("storyId") UUID storyId);

    /**
     * Stickers for several stories at once, for a story set.
     *
     * <p>Opening somebody's stories fetches five or six frames, each of which may carry overlays. Per-frame
     * loading would be six queries for something the viewer sees as one screen.
     */
    @Query("SELECT s FROM StoryStickerEntity s WHERE s.storyId IN :storyIds")
    List<StoryStickerEntity> findByStories(@Param("storyIds") Collection<UUID> storyIds);
}
