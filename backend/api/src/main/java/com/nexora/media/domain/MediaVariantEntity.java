package com.nexora.media.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A derived rendition of an asset.
 *
 * <p>Variants exist so a client can request the size matching its slot. Serving a 2048 px image into a
 * 360 px slot is not a quality decision, it is somebody's mobile data allowance — the single largest
 * avoidable cost in a social feed, for us in CDN egress and for the user in bytes.
 *
 * <p>{@code ORIGINAL} is a variant like any other so that the promoted copy has a row and can be reasoned
 * about, deleted and re-derived uniformly. Without it the original would be the one file the pipeline knows
 * about only implicitly, through the asset's own {@code storage_key}.
 */
@Entity
@Table(name = "media_variant")
public class MediaVariantEntity {

    /**
     * The variant ladder.
     *
     * <p>{@code HLS_*} rows point at one rung's media playlist; its segments sit beside it under the same
     * prefix. {@code POSTER} is the still frame shown before playback. Both are produced by
     * {@code VideoProcessingWorker}.
     */
    public enum Variant {
        THUMB, SMALL, MEDIUM, LARGE, ORIGINAL, POSTER,
        HLS_360, HLS_480, HLS_720, HLS_1080;

        /** Longest-edge target in pixels, or 0 for variants that are not a resize. */
        public int longestEdge() {
            return switch (this) {
                case THUMB -> 160;
                case SMALL -> 480;
                case MEDIUM -> 1080;
                case LARGE -> 2048;
                default -> 0;
            };
        }

        public boolean isImageRendition() {
            return longestEdge() > 0;
        }

        public boolean isHls() {
            return name().startsWith("HLS_");
        }

        /** The rung's short-side height, for HLS variants; 0 otherwise. */
        public int hlsHeight() {
            return isHls() ? Integer.parseInt(name().substring(4)) : 0;
        }
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "asset_id", nullable = false, updatable = false)
    private UUID assetId;

    @Column(name = "variant", nullable = false, length = 16, updatable = false)
    private String variant;

    @Column(name = "storage_key", nullable = false, length = 500)
    private String storageKey;

    @Column(name = "content_type", nullable = false, length = 100)
    private String contentType;

    @Column(name = "byte_size")
    private Long byteSize;

    @Column(name = "width")
    private Integer width;

    @Column(name = "height")
    private Integer height;

    @Column(name = "bitrate_kbps")
    private Integer bitrateKbps;

    @Column(name = "hls_codecs", length = 32)
    private String hlsCodecs;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected MediaVariantEntity() {
        // JPA
    }

    public MediaVariantEntity(UUID id, UUID assetId, Variant variant, String storageKey,
                              String contentType, Long byteSize, Integer width, Integer height,
                              Instant now) {
        this.id = id;
        this.assetId = assetId;
        this.variant = variant.name();
        this.storageKey = storageKey;
        this.contentType = contentType;
        this.byteSize = byteSize;
        this.width = width;
        this.height = height;
        this.createdAt = now;
    }

    public MediaVariantEntity(UUID id, UUID assetId, Variant variant, String storageKey,
                              String contentType, Long byteSize, Integer width, Integer height,
                              Integer bitrateKbps, Instant now) {
        this(id, assetId, variant, storageKey, contentType, byteSize, width, height, now);
        this.bitrateKbps = bitrateKbps;
    }

    public MediaVariantEntity(UUID id, UUID assetId, Variant variant, String storageKey,
                              String contentType, Long byteSize, Integer width, Integer height,
                              Integer bitrateKbps, String hlsCodecs, Instant now) {
        this(id, assetId, variant, storageKey, contentType, byteSize, width, height, bitrateKbps, now);
        if (hlsCodecs != null && (!variant.isHls() || !HlsCodecs.verified(hlsCodecs))) {
            throw new IllegalArgumentException("Invalid HLS codec metadata");
        }
        this.hlsCodecs = hlsCodecs;
    }

    public String getHlsCodecs() {
        return hlsCodecs;
    }

    public UUID getId() {
        return id;
    }

    public UUID getAssetId() {
        return assetId;
    }

    public Variant getVariant() {
        return Variant.valueOf(variant);
    }

    public String getStorageKey() {
        return storageKey;
    }

    public String getContentType() {
        return contentType;
    }

    public Long getByteSize() {
        return byteSize;
    }

    public Integer getWidth() {
        return width;
    }

    public Integer getHeight() {
        return height;
    }

    public Integer getBitrateKbps() {
        return bitrateKbps;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "MediaVariantEntity[asset=%s, variant=%s, %sx%s]"
                .formatted(assetId, variant, width, height);
    }
}
