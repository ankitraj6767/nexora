package com.nexora.reactions.domain;

import com.nexora.reactions.api.ReactionTarget;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One actor's reaction to one target.
 *
 * <p>A unique index on {@code (target_type, target_id, actor_id)} enforces one reaction per actor per
 * target. Changing reaction type therefore <em>replaces</em> rather than adds, which is why the API verb is
 * {@code PUT}: a double-tap on a flaky connection converges on the same state instead of producing two
 * rows or a 409 the user cannot act on.
 */
@Entity
@Table(name = "reactions_reaction")
public class ReactionEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "target_type", nullable = false, length = 16, updatable = false)
    private String targetType;

    @Column(name = "target_id", nullable = false, updatable = false)
    private UUID targetId;

    @Column(name = "actor_id", nullable = false, updatable = false)
    private UUID actorId;

    /**
     * References {@code reactions_type(key)}.
     *
     * <p>A foreign key to a table rather than an enum column, because adding a reaction should be a row
     * insert and not a deploy. The set is read at startup and exposed through
     * {@code GET /api/v1/meta/reaction-types} so clients never hardcode it either.
     */
    @Column(name = "reaction_type", nullable = false, length = 24)
    private String reactionType;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ReactionEntity() {
        // JPA
    }

    public ReactionEntity(UUID id, ReactionTarget targetType, UUID targetId, UUID actorId,
                          String reactionType, Instant createdAt) {
        this.id = id;
        this.targetType = targetType.name();
        this.targetId = targetId;
        this.actorId = actorId;
        this.reactionType = reactionType;
        this.createdAt = createdAt;
    }

    /**
     * Changes the reaction type in place.
     *
     * <p>Keeps the original {@code createdAt}. The timestamp records when this person first reacted, which
     * is what a notification and an engagement signal care about; resetting it on every change would make
     * switching from LIKE to LOVE look like a brand-new interaction.
     */
    public void changeType(String newType) {
        this.reactionType = newType;
    }

    public UUID getId() {
        return id;
    }

    public ReactionTarget getTargetType() {
        return ReactionTarget.valueOf(targetType);
    }

    public UUID getTargetId() {
        return targetId;
    }

    public UUID getActorId() {
        return actorId;
    }

    public String getReactionType() {
        return reactionType;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "ReactionEntity[id=%s, target=%s/%s, type=%s]"
                .formatted(id, targetType, targetId, reactionType);
    }
}
