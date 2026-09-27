package com.nexora.moderation.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * An active or historical {@code CONTENT_REACH_LIMIT} on one piece of content.
 *
 * <p>Keyed by content rather than hanging off the decision, which is the whole reason it exists: before this row,
 * a reach-limit decision left nothing a feed could look up by post id, so the enforcement had no effect anywhere.
 * See {@link com.nexora.moderation.api.ReachLimits} for what reads it.
 *
 * <p>Never deleted. Lifting — by appeal, by a moderator, or by expiry — sets {@code liftedAt}, so the history of
 * what was limited and for how long survives for the transparency report and for an appeal about the appeal.
 */
@Entity
@Table(name = "moderation_reach_limit")
public class ReachLimitEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "content_type", nullable = false, length = 24, updatable = false)
    private String contentType;

    @Column(name = "content_id", nullable = false, updatable = false)
    private UUID contentId;

    @Column(name = "decision_id", updatable = false)
    private UUID decisionId;

    @Column(name = "case_id", updatable = false)
    private UUID caseId;

    @Column(name = "applied_at", nullable = false, updatable = false)
    private Instant appliedAt;

    @Column(name = "expires_at", updatable = false)
    private Instant expiresAt;

    @Column(name = "lifted_at")
    private Instant liftedAt;

    @Column(name = "lifted_by")
    private UUID liftedBy;

    protected ReachLimitEntity() {
        // JPA
    }

    public ReachLimitEntity(UUID id, SafetyLabelEntity.ContentType contentType, UUID contentId, UUID decisionId,
                            UUID caseId, Instant appliedAt, Instant expiresAt) {
        this.id = id;
        this.contentType = contentType.name();
        this.contentId = contentId;
        this.decisionId = decisionId;
        this.caseId = caseId;
        this.appliedAt = appliedAt;
        this.expiresAt = expiresAt;
    }

    /**
     * Lifts the limit. Idempotent: lifting twice keeps the first time, because a retried reversal must not make
     * the lift look later than it was.
     *
     * @param actorId the reviewer, or null when the limit simply expired
     */
    public void lift(UUID actorId, Instant now) {
        if (liftedAt == null) {
            this.liftedAt = now;
            this.liftedBy = actorId;
        }
    }

    public boolean isActiveAt(Instant when) {
        return liftedAt == null && (expiresAt == null || expiresAt.isAfter(when));
    }

    public UUID getId() {
        return id;
    }

    public String getContentType() {
        return contentType;
    }

    public UUID getContentId() {
        return contentId;
    }

    public UUID getDecisionId() {
        return decisionId;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getLiftedAt() {
        return liftedAt;
    }
}
