package com.nexora.socialgraph.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * An asymmetric follow edge.
 *
 * <p>{@code PENDING} exists for accounts that require approval. A pending edge grants <b>no</b>
 * visibility — that is the whole point of approval, and treating pending as active would make a private
 * account public to anyone who pressed the button.
 */
@Entity
@Table(name = "socialgraph_follow")
public class FollowEntity {

    public enum State {
        ACTIVE, PENDING
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "follower_id", nullable = false, updatable = false)
    private UUID followerId;

    @Column(name = "followee_id", nullable = false, updatable = false)
    private UUID followeeId;

    @Column(name = "state", nullable = false, length = 16)
    private String state = State.ACTIVE.name();

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected FollowEntity() {
        // JPA
    }

    public FollowEntity(UUID id, UUID followerId, UUID followeeId, State state, Instant createdAt) {
        this.id = id;
        this.followerId = followerId;
        this.followeeId = followeeId;
        this.state = state.name();
        this.createdAt = createdAt;
    }

    public void approve() {
        this.state = State.ACTIVE.name();
    }

    public boolean isActive() {
        return State.ACTIVE.name().equals(state);
    }

    public UUID getId() {
        return id;
    }

    public UUID getFollowerId() {
        return followerId;
    }

    public UUID getFolloweeId() {
        return followeeId;
    }

    public String getState() {
        return state;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
