package com.nexora.communities.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A request to join a community that requires approval.
 *
 * <h2>Why a decided request is kept</h2>
 * A denial that leaves no row is a denial that can be re-submitted immediately and forever, which turns the
 * approval queue into a channel the applicant controls. Keeping the row lets the queue show a moderator that
 * this account has asked before and been refused — which is usually the single most relevant fact about the
 * request in front of them.
 *
 * <p>It is <b>not</b> a permanent bar. Re-applying after a denial is allowed, because a community's answer can
 * change and because the alternative is a shadow ban that nobody chose. A moderator who wants a permanent
 * refusal uses a ban, which is a deliberate, logged, separate act.
 *
 * <h2>{@code PENDING} is unique per pair, and the database enforces it</h2>
 * {@code communities_join_request_pending_unique} is a partial unique index on {@code (community_id, user_id)
 * WHERE state = 'PENDING'}. So a double tap cannot produce two pending requests for one person, and the queue
 * cannot show the same applicant twice. The application checks first for a clean error; the index is what
 * makes it correct under concurrency.
 */
@Entity
@Table(name = "communities_join_request")
public class JoinRequestEntity {

    public static final int MESSAGE_MAX = 500;

    public enum State {
        PENDING, APPROVED, DENIED, CANCELLED
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /**
     * What the applicant wrote about themselves. Optional.
     *
     * <p>Readable by the community's moderators and by the applicant, and by nobody else. It is plain text and
     * is never rendered as markup, for the same reason a post body is not.
     */
    @Column(name = "message", length = MESSAGE_MAX)
    private String message;

    @Column(name = "state", nullable = false, length = 16)
    private String state = State.PENDING.name();

    @Column(name = "decided_by")
    private UUID decidedBy;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "decided_at")
    private Instant decidedAt;

    protected JoinRequestEntity() {
        // JPA
    }

    private JoinRequestEntity(UUID id, UUID communityId, UUID userId, String message, Instant createdAt) {
        this.id = id;
        this.communityId = communityId;
        this.userId = userId;
        this.message = message;
        this.createdAt = createdAt;
    }

    public static JoinRequestEntity pending(UUID id, UUID communityId, UUID userId, String message,
                                            Instant now) {
        return new JoinRequestEntity(id, communityId, userId, message, now);
    }

    // ------------------------------------------------------------------ transitions

    public void approve(UUID moderatorId, Instant now) {
        decide(State.APPROVED, moderatorId, now);
    }

    public void deny(UUID moderatorId, Instant now) {
        decide(State.DENIED, moderatorId, now);
    }

    /**
     * Withdrawn by the applicant.
     *
     * <p>{@code decidedBy} is set to the applicant, not left null. "Who decided this" having an answer for
     * every non-pending row is what stops the moderation log needing a special case, and a cancellation is a
     * decision — it was just made by the other party.
     */
    public void cancel(Instant now) {
        decide(State.CANCELLED, this.userId, now);
    }

    private void decide(State newState, UUID actorId, Instant now) {
        if (!isPending()) throw new IllegalStateException("Join request already decided");
        this.state = newState.name();
        this.decidedBy = actorId;
        this.decidedAt = now;
    }

    // ------------------------------------------------------------------ queries

    public boolean isPending() {
        return State.PENDING.name().equals(state);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getMessage() {
        return message;
    }

    public State getState() {
        return State.valueOf(state);
    }

    public UUID getDecidedBy() {
        return decidedBy;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDecidedAt() {
        return decidedAt;
    }

    /** Never prints the message: it is user-supplied text. */
    @Override
    public String toString() {
        return "JoinRequestEntity[id=%s, communityId=%s, userId=%s, state=%s]"
                .formatted(id, communityId, userId, state);
    }
}
