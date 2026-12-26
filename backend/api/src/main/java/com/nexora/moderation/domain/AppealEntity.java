package com.nexora.moderation.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * An appeal against a decision.
 *
 * <h2>An appeal can never increase a penalty</h2>
 * {@link Outcome} has no rung above the original. {@code MODIFIED} exists to <em>reduce</em>, and the service
 * refuses a modification that is more severe than what was appealed. The reason is that a risky appeal is not
 * a right: if appealing could make things worse, the people most in need of one — somebody wrongly caught by
 * an automated containment, somebody whose first language is not the reviewer's — would not use it.
 *
 * <h2>{@code NotOriginalDecider} is a database constraint, not a service check</h2>
 * The schema carries {@code CHECK (decided_by IS DISTINCT FROM appellant_id)}, and the service additionally
 * refuses the original decider. The overlap is deliberate. The constraint catches the case a service check
 * cannot: a data fix, a migration, an admin tool. An appeal reviewed by the person being appealed against is
 * not an appeal at all, so the guarantee is worth holding in two places.
 *
 * <h2>One appeal per decision</h2>
 * {@code UNIQUE (decision_id)}. A second requires new information and a specific permission, because
 * unlimited appeals are a denial-of-service on the appeals queue — and the appeals queue is the one whose
 * depth directly determines how long a wrongly-penalised person stays penalised.
 */
@Entity
@Table(name = "moderation_appeal")
public class AppealEntity {

    public enum Status {
        RECEIVED, IN_REVIEW, DECIDED
    }

    public enum Outcome {
        /** The original decision stands. */
        UPHELD,
        /** The original decision was wrong. Strikes are expunged and content restored. */
        OVERTURNED,
        /** Reduced — never increased. */
        MODIFIED,
        /** Not an appeal we can act on: no decision cited, or the appellant is not the subject. */
        INVALID;

        public boolean reversesTheDecision() {
            return this == OVERTURNED || this == MODIFIED;
        }
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "decision_id", nullable = false, updatable = false)
    private UUID decisionId;

    @Column(name = "appellant_id", nullable = false, updatable = false)
    private UUID appellantId;

    @Column(name = "statement", length = 2000, updatable = false)
    private String statement;

    @Column(name = "structured_reason", length = 48, updatable = false)
    private String structuredReason;

    /*
     * evidence_refs (jsonb) is deliberately UNMAPPED, for the same reason as
     * DecisionEntity.contentRefs: nothing populates it, and a plain String mapping would make every insert
     * fail because Hibernate sends a String to a jsonb column as varchar. An appeal that lets somebody attach
     * evidence needs @JdbcTypeCode(SqlTypes.JSON) here, not a String.
     */

    @Column(name = "status", nullable = false, length = 16)
    private String status = Status.RECEIVED.name();

    @Column(name = "assignee_id")
    private UUID assigneeId;

    @Column(name = "decided_by")
    private UUID decidedBy;

    @Column(name = "outcome", length = 16)
    private String outcome;

    @Column(name = "outcome_note", length = 2000)
    private String outcomeNote;

    @Column(name = "sla_deadline", nullable = false)
    private Instant slaDeadline;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "decided_at")
    private Instant decidedAt;

    protected AppealEntity() {
        // JPA
    }

    public AppealEntity(UUID id, UUID decisionId, UUID appellantId, String statement,
                        String structuredReason, Instant now, Instant slaDeadline) {
        this.id = id;
        this.decisionId = decisionId;
        this.appellantId = appellantId;
        this.statement = statement;
        this.structuredReason = structuredReason;
        this.createdAt = now;
        this.slaDeadline = slaDeadline;
        this.status = Status.RECEIVED.name();
    }

    public void assignTo(UUID reviewerId) {
        requireOpen();
        if (getStatus() == Status.IN_REVIEW) {
            if (reviewerId.equals(assigneeId)) {
                return;
            }
            throw new IllegalStateException("An in-review appeal cannot be reassigned.");
        }
        this.assigneeId = reviewerId;
        this.status = Status.IN_REVIEW.name();
    }

    public void decide(UUID reviewerId, Outcome result, String note, Instant now) {
        requireOpen();
        this.decidedBy = reviewerId;
        this.outcome = result.name();
        this.outcomeNote = note;
        this.decidedAt = now;
        this.status = Status.DECIDED.name();
    }

    /**
     * A decision is terminal. Also recognize the markers left by a legacy reassignment that wrote
     * IN_REVIEW over DECIDED without clearing the recorded outcome.
     */
    public boolean isDecided() {
        return Status.DECIDED.name().equals(status) || decidedAt != null || decidedBy != null || outcome != null;
    }

    private void requireOpen() {
        if (isDecided()) {
            throw new IllegalStateException("A decided appeal cannot be changed.");
        }
    }

    public UUID getId() {
        return id;
    }

    public UUID getDecisionId() {
        return decisionId;
    }

    public UUID getAppellantId() {
        return appellantId;
    }

    public String getStatement() {
        return statement;
    }

    public String getStructuredReason() {
        return structuredReason;
    }

    public Status getStatus() {
        return isDecided() ? Status.DECIDED : Status.valueOf(status);
    }

    public UUID getAssigneeId() {
        return assigneeId;
    }

    public UUID getDecidedBy() {
        return decidedBy;
    }

    public Outcome getOutcome() {
        return outcome == null ? null : Outcome.valueOf(outcome);
    }

    public String getOutcomeNote() {
        return outcomeNote;
    }

    public Instant getSlaDeadline() {
        return slaDeadline;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDecidedAt() {
        return decidedAt;
    }

    /** Never prints the statement: it is what a user wrote about their own case. */
    @Override
    public String toString() {
        return "AppealEntity[id=%s, decision=%s, status=%s, outcome=%s]"
                .formatted(id, decisionId, status, outcome);
    }
}
