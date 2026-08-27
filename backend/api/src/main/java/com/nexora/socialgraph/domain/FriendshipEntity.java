package com.nexora.socialgraph.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A symmetric friendship, stored exactly once.
 *
 * <p>The database enforces {@code user_a_id < user_b_id}, so a friendship is one row under a canonical
 * ordering. Storing both directions would double the table and, worse, create a bug class that cannot
 * occur here at all: "the reverse row is missing", where A sees B as a friend and B does not see A.
 *
 * <p>Every caller must canonicalise before querying. {@link #canonicalLow} and {@link #canonicalHigh}
 * are the only sanctioned way to do it.
 */
@Entity
@Table(name = "socialgraph_friendship")
public class FriendshipEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_a_id", nullable = false, updatable = false)
    private UUID userAId;

    @Column(name = "user_b_id", nullable = false, updatable = false)
    private UUID userBId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Which side sent the accepted request. Occasionally decisive in a harassment case. */
    @Column(name = "initiated_by")
    private UUID initiatedBy;

    protected FriendshipEntity() {
        // JPA
    }

    private FriendshipEntity(UUID id, UUID userAId, UUID userBId, UUID initiatedBy, Instant createdAt) {
        this.id = id;
        this.userAId = userAId;
        this.userBId = userBId;
        this.initiatedBy = initiatedBy;
        this.createdAt = createdAt;
    }

    /** Builds a row in canonical order, whichever way round the arguments arrive. */
    public static FriendshipEntity between(UUID id, UUID one, UUID other, UUID initiatedBy,
                                           Instant createdAt) {
        return new FriendshipEntity(id, canonicalLow(one, other), canonicalHigh(one, other),
                initiatedBy, createdAt);
    }

    /** The lower of the pair under the ordering the table's check constraint enforces. */
    public static UUID canonicalLow(UUID one, UUID other) {
        return one.compareTo(other) < 0 ? one : other;
    }

    public static UUID canonicalHigh(UUID one, UUID other) {
        return one.compareTo(other) < 0 ? other : one;
    }

    /** The other party, given one of them. */
    public UUID otherThan(UUID userId) {
        return userAId.equals(userId) ? userBId : userAId;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserAId() {
        return userAId;
    }

    public UUID getUserBId() {
        return userBId;
    }

    public UUID getInitiatedBy() {
        return initiatedBy;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
