package com.nexora.socialgraph.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One directed friend request.
 *
 * <h2>Terminal rows are kept, not deleted</h2>
 * A declined or cancelled request stays in the table. That is what makes the re-request cooldown possible:
 * without the row there is nothing to consult, and "A declined B" would have to be inferred from the absence
 * of a friendship, which is also what "B never asked" looks like.
 *
 * <p>The partial unique index {@code socialgraph_friend_request_pending_unique} covers only
 * {@code state = 'PENDING'}, so keeping history costs nothing: a pair may accumulate many terminal rows and
 * still have at most one live request.
 *
 * <h2>State is a string column, not an ordinal</h2>
 * {@link EnumType#STRING} against a {@code varchar(16)} with a check constraint. An ordinal would make
 * reordering this enum a silent data corruption — insert a value in the middle and every existing row means
 * something different — and it would make the database column unreadable to anyone running a query by hand
 * during an incident.
 */
@Entity
@Table(name = "socialgraph_friend_request")
public class FriendRequestEntity {

    /**
     * Request lifecycle. Only {@code PENDING} is live; the rest are terminal and never transition again.
     *
     * <p>{@code DECLINED} and {@code CANCELLED} are distinct because they mean opposite things about who
     * withdrew: the addressee said no, or the requester changed their mind. Only the first suppresses
     * re-requests — a requester who cancels their own request has not been refused by anyone, and barring
     * them for a month would punish a mis-tap.
     */
    public enum State {
        PENDING,
        ACCEPTED,
        DECLINED,
        CANCELLED
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "requester_id", nullable = false, updatable = false)
    private UUID requesterId;

    @Column(name = "addressee_id", nullable = false, updatable = false)
    private UUID addresseeId;

    @Enumerated(EnumType.STRING)
    @Column(name = "state", nullable = false, length = 16)
    private State state;

    /** Optional note from the requester. Capped at 300 characters by the column. */
    @Column(name = "message", length = 300, updatable = false)
    private String message;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "decided_at")
    private Instant decidedAt;

    protected FriendRequestEntity() {
        // JPA
    }

    public FriendRequestEntity(UUID id, UUID requesterId, UUID addresseeId, String message,
                               Instant createdAt) {
        this.id = id;
        this.requesterId = requesterId;
        this.addresseeId = addresseeId;
        this.state = State.PENDING;
        this.message = message;
        this.createdAt = createdAt;
    }

    /**
     * Moves the request to a terminal state.
     *
     * <p>Refuses to re-decide an already-decided request. Two reviewers of the same row — an accept racing a
     * decline, or a double-tapped button — must not both win, and silently overwriting the first decision
     * would let a decline erase an accept that had already created a friendship.
     */
    public void decide(State terminal, Instant at) {
        if (terminal == State.PENDING) {
            throw new IllegalArgumentException("PENDING is not a terminal state.");
        }
        if (this.state != State.PENDING) {
            throw new IllegalStateException(
                    "Friend request " + id + " is already " + this.state + ".");
        }
        this.state = terminal;
        this.decidedAt = at;
    }

    public boolean isPending() {
        return state == State.PENDING;
    }

    /** The party who did not send it. */
    public UUID otherThan(UUID userId) {
        return requesterId.equals(userId) ? addresseeId : requesterId;
    }

    public UUID getId() {
        return id;
    }

    public UUID getRequesterId() {
        return requesterId;
    }

    public UUID getAddresseeId() {
        return addresseeId;
    }

    public State getState() {
        return state;
    }

    public String getMessage() {
        return message;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDecidedAt() {
        return decidedAt;
    }
}
