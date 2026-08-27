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
 * A restriction. The quiet control.
 *
 * <p>A restricted account's comments on the owner's content are held for approval and visible only to
 * themselves; their messages go to requests; they get no read receipts. They are <b>never told</b>, and
 * that silence is the entire feature — it exists for situations where a block would escalate rather than
 * de-escalate.
 *
 * <p>Because it must stay invisible, restriction is applied <em>after</em> the audience and setting
 * checks in the visibility algorithm and never changes an error code. A restricted viewer sees a normal
 * page with their own comment on it.
 */
@Entity
@Table(name = "socialgraph_restrict")
public class RestrictEntity {

    @EmbeddedId
    private Key key;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected RestrictEntity() {
        // JPA
    }

    public RestrictEntity(UUID ownerId, UUID targetId, Instant createdAt) {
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
