package com.nexora.socialgraph.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * A close-friend grant. Asymmetric by design.
 *
 * <p>{@code owner} listing {@code target} does not imply the reverse. The {@code CLOSE_FRIENDS} audience
 * means "the people I chose", not "a mutual tier" — so the evaluator asks
 * "does the <em>author</em> list the viewer", never the other way round.
 */
@Entity
@Table(name = "socialgraph_close_friend")
public class CloseFriendEntity {

    @EmbeddedId
    private Key key;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected CloseFriendEntity() {
        // JPA
    }

    public CloseFriendEntity(UUID ownerId, UUID targetId, Instant createdAt) {
        this.key = new Key(ownerId, targetId);
        this.createdAt = createdAt;
    }

    public UUID getOwnerId() {
        return key.ownerId;
    }

    public UUID getTargetId() {
        return key.targetId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Composite key: the table has no surrogate id because the pair <em>is</em> the identity. */
    @Embeddable
    public static class Key implements Serializable {

        @Column(name = "owner_id", nullable = false, updatable = false)
        private UUID ownerId;

        @Column(name = "target_id", nullable = false, updatable = false)
        private UUID targetId;

        protected Key() {
            // JPA
        }

        public Key(UUID ownerId, UUID targetId) {
            this.ownerId = ownerId;
            this.targetId = targetId;
        }

        public UUID getOwnerId() {
            return ownerId;
        }

        public UUID getTargetId() {
            return targetId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            return other instanceof Key key
                    && Objects.equals(ownerId, key.ownerId)
                    && Objects.equals(targetId, key.targetId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(ownerId, targetId);
        }
    }
}
