package com.nexora.posts.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.util.Objects;
import java.util.UUID;

/**
 * The ordered link between a post and its media.
 *
 * <h2>Why the order is stored and not derived</h2>
 * A gallery's order is authorship. The photographer put the wide shot first and the detail second, and
 * deriving the order from asset id — which is UUIDv7 and therefore upload-ordered — would silently reorder
 * every gallery whose author dragged an image before publishing. Upload order and display order are different
 * things and only one of them is a decision the user made.
 *
 * <h2>Why this is a join table rather than an array column</h2>
 * {@code posts_post} could carry {@code media_asset_id[]}. It does not, because the reverse lookup — "what is
 * this asset attached to" — is needed by the orphan reaper and by moderation, and an array column makes that a
 * sequential scan. The join table indexes it in both directions.
 *
 * <p>No foreign key to {@code media_asset}: it belongs to another module, and cross-module foreign keys are
 * what make a module impossible to extract later ({@code MODULE_BOUNDARIES.md} rule 4). Referential integrity
 * across the boundary is maintained by {@code MediaAccess.attach} refusing unknown assets, and a dangling id
 * degrades to an absent image rather than to a broken page.
 */
@Entity
@Table(name = "posts_media")
@IdClass(PostMediaEntity.Key.class)
public class PostMediaEntity {

    @Id
    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    @Id
    @Column(name = "media_asset_id", nullable = false, updatable = false)
    private UUID mediaAssetId;

    @Column(name = "sort_order", nullable = false)
    private short sortOrder;

    protected PostMediaEntity() {
        // JPA
    }

    public PostMediaEntity(UUID postId, UUID mediaAssetId, int sortOrder) {
        this.postId = postId;
        this.mediaAssetId = mediaAssetId;
        this.sortOrder = (short) sortOrder;
    }

    public UUID getPostId() {
        return postId;
    }

    public UUID getMediaAssetId() {
        return mediaAssetId;
    }

    public int getSortOrder() {
        return sortOrder;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof PostMediaEntity that)) {
            return false;
        }
        return Objects.equals(postId, that.postId) && Objects.equals(mediaAssetId, that.mediaAssetId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(postId, mediaAssetId);
    }

    @Override
    public String toString() {
        return "PostMediaEntity[post=%s, asset=%s, order=%d]".formatted(postId, mediaAssetId, sortOrder);
    }

    /** Composite key. Must be a separate type with value semantics for {@code @IdClass}. */
    public static class Key implements Serializable {

        private UUID postId;
        private UUID mediaAssetId;

        public Key() {
        }

        public Key(UUID postId, UUID mediaAssetId) {
            this.postId = postId;
            this.mediaAssetId = mediaAssetId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key that)) {
                return false;
            }
            return Objects.equals(postId, that.postId) && Objects.equals(mediaAssetId, that.mediaAssetId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(postId, mediaAssetId);
        }
    }
}
