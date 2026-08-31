package com.nexora.pages.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.UUID;

/**
 * A request for a verification badge, and its decision.
 *
 * <h2>Evidence is a list of references, never uploaded documents</h2>
 * {@code evidence_refs} holds URLs and media asset ids the requester already controls — a company registration
 * page, a press mention, an existing verified account elsewhere. It deliberately does not accept identity
 * documents: a passport scan in this table would be the most sensitive data in the database, held for a
 * discretionary badge, with a retention policy nobody has written. If verification ever needs identity documents
 * it needs a separate store with its own encryption and its own deletion path, not this column.
 */
@Entity
@Table(name = "pages_verification_request")
public class VerificationRequestEntity {

    /** Matches {@code pages_verification_request_state_valid}. */
    public enum State {
        PENDING, APPROVED, REJECTED
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "page_id", nullable = false, updatable = false)
    private UUID pageId;

    @Column(name = "requested_by", nullable = false, updatable = false)
    private UUID requestedBy;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "evidence_refs", columnDefinition = "jsonb")
    private String evidenceRefs;

    @Column(name = "state", nullable = false, length = 16)
    private String state = State.PENDING.name();

    @Column(name = "decided_by")
    private UUID decidedBy;

    @Column(name = "decision_note", length = 1000)
    private String decisionNote;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "decided_at")
    private Instant decidedAt;

    protected VerificationRequestEntity() {
        // JPA
    }

    public static VerificationRequestEntity open(UUID id, UUID pageId, UUID requestedBy,
                                                 String evidenceJson, Instant now) {
        VerificationRequestEntity request = new VerificationRequestEntity();
        request.id = id;
        request.pageId = pageId;
        request.requestedBy = requestedBy;
        request.evidenceRefs = evidenceJson == null || evidenceJson.isBlank() ? "[]" : evidenceJson;
        request.state = State.PENDING.name();
        request.createdAt = now;
        return request;
    }

    /**
     * Records a decision.
     *
     * <p>A note is required for a rejection and optional for an approval. That asymmetry is deliberate: an
     * approval needs no explanation to the requester, and a rejection with no reason is one they cannot act on —
     * so they resubmit, and the queue grows.
     */
    public void decide(State outcome, UUID decidedBy, String note, Instant now) {
        if (outcome == State.PENDING) {
            throw new IllegalArgumentException("A decision cannot be PENDING.");
        }
        if (outcome == State.REJECTED && (note == null || note.isBlank())) {
            throw new IllegalArgumentException("A rejection needs a reason the requester can act on.");
        }
        this.state = outcome.name();
        this.decidedBy = decidedBy;
        this.decisionNote = note;
        this.decidedAt = now;
    }

    public boolean isPending() {
        return State.PENDING.name().equals(state);
    }

    public UUID getId() {
        return id;
    }

    public UUID getPageId() {
        return pageId;
    }

    public UUID getRequestedBy() {
        return requestedBy;
    }

    public String getEvidenceRefs() {
        return evidenceRefs;
    }

    public State getState() {
        return State.valueOf(state);
    }

    public UUID getDecidedBy() {
        return decidedBy;
    }

    public String getDecisionNote() {
        return decisionNote;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDecidedAt() {
        return decidedAt;
    }

    @Override
    public String toString() {
        return "VerificationRequestEntity[id=%s, page=%s, state=%s]".formatted(id, pageId, state);
    }
}
