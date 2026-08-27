package com.nexora.posts.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.util.Objects;
import java.util.UUID;

/**
 * Membership of a single post's custom audience.
 *
 * <p>Backs {@link com.nexora.privacy.api.Audience#CUSTOM}. Membership is the <em>whole</em> test: a custom
 * audience never falls back to a broader tier, so an author who chose "custom" and selected nobody has
 * published to nobody. That is the honest reading of the choice, and the alternative — quietly widening to
 * followers — would be the worst possible surprise.
 */
@Entity
@Table(name = "posts_custom_audience_member")
public class CustomAudienceMemberEntity {

    @EmbeddedId
    private Key key;

    protected CustomAudienceMemberEntity() {
        // JPA
    }

    public CustomAudienceMemberEntity(UUID postId, UUID userId) {
        this.key = new Key(postId, userId);
    }

    public UUID getPostId() {
        return key.postId;
    }

    public UUID getUserId() {
        return key.userId;
    }

    @Embeddable
    public static class Key implements Serializable {

        @Column(name = "post_id", nullable = false, updatable = false)
        private UUID postId;

        @Column(name = "user_id", nullable = false, updatable = false)
        private UUID userId;

        protected Key() {
            // JPA
        }

        public Key(UUID postId, UUID userId) {
            this.postId = postId;
            this.userId = userId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            return other instanceof Key key
                    && Objects.equals(postId, key.postId)
                    && Objects.equals(userId, key.userId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(postId, userId);
        }
    }
}
