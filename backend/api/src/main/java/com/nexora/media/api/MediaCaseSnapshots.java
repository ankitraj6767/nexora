package com.nexora.media.api;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * A media asset's facts for the moderation staff lookup ({@code GET /api/v1/moderation/content/MEDIA/{id}}).
 *
 * <p>Not gated, for the reason {@code posts.api.PostCaseSnapshots} gives: a reviewer must see an asset the reporter
 * could see and they cannot, including one whose post was removed. Moderation gates the call — the route needs
 * {@code posts:post:read:case} and {@code media:asset:read:case}, a justification, and writes an audit row — and
 * renders the asset through {@link MediaAccess#renderAll}, so the signed URLs are the ordinary short-lived ones. Do
 * not call this from any other surface.
 *
 * <p>No storage key, bucket, hash or scanner detail: what a reviewer needs is who uploaded it, what it is, where it
 * is attached and whether it is still live.
 */
public interface MediaCaseSnapshots {

    /** Includes a deleted asset, flagged, so a reviewer can see that something was removed. Empty when unknown. */
    Optional<Snapshot> assetSnapshot(UUID assetId);

    /**
     * @param attachedToType {@code POST}, {@code COMMENT}, {@code MESSAGE}, {@code STORY}, … or null when unattached
     * @param deleted        the owner deleted it; it no longer renders
     */
    record Snapshot(UUID assetId, UUID ownerId, String kind, String status, String contentType, Integer width,
                    Integer height, Integer durationMs, String altText, String attachedToType, UUID attachedToId,
                    boolean deleted, Instant createdAt) {
        /** Never prints the alt text, which is author prose. */
        @Override
        public String toString() {
            return "MediaCaseSnapshot[%s]".formatted(assetId);
        }
    }
}
