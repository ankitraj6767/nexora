package com.nexora.socialgraph.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A block. Stored one-directional, always evaluated bidirectionally.
 *
 * <p>Nexora has no one-way block, deliberately. A one-way block leaves the blocker visible to the person
 * they are trying to get away from, which inverts who the feature is for. Reading it in both directions
 * is a single indexed lookup because the table carries a reverse index.
 *
 * <p>Creating a block also destroys the follow, friendship and close-friend edges between the pair. That
 * is not a convenience: leaving a friendship in place would mean a blocked account still satisfied a
 * {@code FRIENDS} audience the moment the block were lifted, and would keep them in the counts.
 */
@Entity
@Table(name = "socialgraph_block")
public class BlockEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "blocker_id", nullable = false, updatable = false)
    private UUID blockerId;

    @Column(name = "blocked_id", nullable = false, updatable = false)
    private UUID blockedId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected BlockEntity() {
        // JPA
    }

    public BlockEntity(UUID id, UUID blockerId, UUID blockedId, Instant createdAt) {
        this.id = id;
        this.blockerId = blockerId;
        this.blockedId = blockedId;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getBlockerId() {
        return blockerId;
    }

    public UUID getBlockedId() {
        return blockedId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
