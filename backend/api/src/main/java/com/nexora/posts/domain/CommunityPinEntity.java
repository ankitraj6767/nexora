package com.nexora.posts.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * A post a community's moderators pinned to the top of the community (V1063, {@code posts_community_pin}).
 *
 * <p>Owned by {@code posts} rather than {@code communities}: a pin is a statement about a post, it has to be checked
 * against the post's own community and state, and {@code communities} must not import {@code posts}. The community
 * id is a raw uuid with no FK (MODULE_BOUNDARIES rule 4); the post id is a real FK, because both rows are ours.
 */
@Entity
@Table(name = "posts_community_pin")
@IdClass(CommunityPinEntity.Key.class)
public class CommunityPinEntity {

    @Id
    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    @Id
    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    /** The moderator who pinned it. Null once that account is erased — the pin is the community's, not theirs. */
    @Column(name = "pinned_by", updatable = false)
    private UUID pinnedBy;

    @Column(name = "pinned_at", nullable = false, updatable = false)
    private Instant pinnedAt;

    protected CommunityPinEntity() {
        // JPA
    }

    public static CommunityPinEntity of(UUID communityId, UUID postId, UUID pinnedBy, Instant now) {
        CommunityPinEntity pin = new CommunityPinEntity();
        pin.communityId = communityId;
        pin.postId = postId;
        pin.pinnedBy = pinnedBy;
        pin.pinnedAt = now;
        return pin;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getPostId() {
        return postId;
    }

    public UUID getPinnedBy() {
        return pinnedBy;
    }

    public Instant getPinnedAt() {
        return pinnedAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {
        private UUID communityId;
        private UUID postId;

        public Key() {
        }

        public Key(UUID communityId, UUID postId) {
            this.communityId = communityId;
            this.postId = postId;
        }

        @Override
        public boolean equals(Object other) {
            return other instanceof Key key
                    && Objects.equals(communityId, key.communityId)
                    && Objects.equals(postId, key.postId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(communityId, postId);
        }
    }
}
