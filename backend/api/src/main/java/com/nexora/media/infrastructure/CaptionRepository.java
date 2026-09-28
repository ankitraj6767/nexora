package com.nexora.media.infrastructure;

import com.nexora.media.domain.MediaCaptionEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code media_caption}. Every read is by video id (the unique index's leading column) and bounded by
 * {@code nexora.media.captions.max-per-video}, so no read here pages.
 */
public interface CaptionRepository extends JpaRepository<MediaCaptionEntity, UUID> {

    List<MediaCaptionEntity> findByVideoAssetIdOrderByLanguage(UUID videoAssetId);

    /** Captions for a page of videos in one query, for {@code MediaService.renderAll}. */
    List<MediaCaptionEntity> findByVideoAssetIdInOrderByLanguage(Collection<UUID> videoAssetIds);

    Optional<MediaCaptionEntity> findByVideoAssetIdAndLanguage(UUID videoAssetId, String language);

    Optional<MediaCaptionEntity> findByCaptionAssetId(UUID captionAssetId);

    long countByVideoAssetId(UUID videoAssetId);
}
