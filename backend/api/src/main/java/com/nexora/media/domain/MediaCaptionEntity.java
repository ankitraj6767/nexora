package com.nexora.media.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A caption track attached to a video: {@code media_caption} (V1045).
 *
 * <p>Bare asset ids rather than associations: both are {@code media_asset} rows the service loads and checks itself
 * (same owner, right kinds, live), and a lazy association would let a caller reach an asset without that check.
 * One row per (video, language), enforced by the table.
 */
@Entity
@Table(name = "media_caption")
public class MediaCaptionEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "video_asset_id", nullable = false, updatable = false)
    private UUID videoAssetId;

    @Column(name = "caption_asset_id", nullable = false, updatable = false)
    private UUID captionAssetId;

    /** Canonical BCP-47 tag. */
    @Column(name = "language", nullable = false, updatable = false, length = 35)
    private String language;

    @Column(name = "label", nullable = false, length = 80)
    private String label;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected MediaCaptionEntity() {
        // JPA
    }

    public MediaCaptionEntity(UUID id, UUID videoAssetId, UUID captionAssetId, String language, String label,
                              Instant createdAt) {
        this.id = id;
        this.videoAssetId = videoAssetId;
        this.captionAssetId = captionAssetId;
        this.language = language;
        this.label = label;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getVideoAssetId() {
        return videoAssetId;
    }

    public UUID getCaptionAssetId() {
        return captionAssetId;
    }

    public String getLanguage() {
        return language;
    }

    public String getLabel() {
        return label;
    }

    /** The label is the one editable field; the language is the row's identity within its video. */
    public void setLabel(String label) {
        this.label = label;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
