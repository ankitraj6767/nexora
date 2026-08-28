package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One person's report, attached to the case it joined.
 *
 * <h2>The unique constraint is a product decision, not a data hygiene one</h2>
 * {@code UNIQUE (reporter_id, target_type, target_id)} means one report per person per thing. A second
 * attempt returns {@code ALREADY_REPORTED}, which is honest and useful — it tells the reporter we already
 * have it. Allowing duplicates would let one determined person generate a hundred reports on one post, and
 * every one of those is queue depth that a reviewer has to dismiss.
 *
 * <p>It also means the report a person filed survives their case being merged, superseded or reopened. The
 * report is what they said; the case is what we do about it.
 *
 * <h2>{@code alsoBlocked}</h2>
 * Recorded because a reporter who also blocked is telling us something a reporter who did not is not: they
 * want this person gone from their experience regardless of our decision. That drives the follow-up message
 * — telling somebody "we removed it" when they have already blocked the author is less useful than telling
 * them "you won't see them either way".
 */
@Entity
@Table(name = "moderation_report")
public class ReportEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "case_id", nullable = false)
    private UUID caseId;

    @Column(name = "reporter_id", nullable = false, updatable = false)
    private UUID reporterId;

    @Column(name = "reason", nullable = false, length = 48, updatable = false)
    private String reason;

    @Column(name = "target_type", nullable = false, length = 24, updatable = false)
    private String targetType;

    @Column(name = "target_id", nullable = false, updatable = false)
    private UUID targetId;

    /** The account behind the target, when there is one. Null for content with no resolvable author. */
    @Column(name = "target_user_id", updatable = false)
    private UUID targetUserId;

    @Column(name = "detail", length = 2000, updatable = false)
    private String detail;

    /**
     * For a conversation report, the message the reporter was looking at.
     *
     * <p>What bounds the evidence window. Without it a message report would either give a reviewer the whole
     * conversation — far more of two people's private messages than any decision needs — or nothing.
     */
    @Column(name = "anchor_message_id", updatable = false)
    private UUID anchorMessageId;

    @Column(name = "also_blocked", nullable = false, updatable = false)
    private boolean alsoBlocked;

    @Column(name = "source_surface", length = 48, updatable = false)
    private String sourceSurface;

    @Column(name = "withdrawn_at")
    private Instant withdrawnAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ReportEntity() {
        // JPA
    }

    public ReportEntity(UUID id, UUID caseId, UUID reporterId, ReportReason reason,
                        String targetType, UUID targetId, UUID targetUserId, String detail,
                        boolean alsoBlocked, String sourceSurface, Instant now) {
        this.id = id;
        this.caseId = caseId;
        this.reporterId = reporterId;
        this.reason = reason.name();
        this.targetType = targetType;
        this.targetId = targetId;
        this.targetUserId = targetUserId;
        this.detail = detail;
        this.alsoBlocked = alsoBlocked;
        this.sourceSurface = sourceSurface;
        this.createdAt = now;
    }

    /**
     * Withdraws the report.
     *
     * <p>Marks rather than deletes, and deliberately does <b>not</b> close the case. A reporter can change
     * their mind or be pressured into withdrawing, and neither is a reason for us to stop looking at content
     * that may break the rules. The withdrawal is recorded because it is relevant context for the reviewer —
     * and because a pattern of report-then-withdraw is itself a signal.
     */
    public void withdraw(Instant now) {
        if (this.withdrawnAt == null) {
            this.withdrawnAt = now;
        }
    }

    /** Re-points the report at a different case, when two cases are merged. */
    public void reassignTo(UUID newCaseId) {
        this.caseId = newCaseId;
    }

    public boolean isWithdrawn() {
        return withdrawnAt != null;
    }

    public UUID getId() {
        return id;
    }

    public UUID getCaseId() {
        return caseId;
    }

    public UUID getReporterId() {
        return reporterId;
    }

    public ReportReason getReason() {
        return ReportReason.valueOf(reason);
    }

    public String getTargetType() {
        return targetType;
    }

    public UUID getTargetId() {
        return targetId;
    }

    public UUID getTargetUserId() {
        return targetUserId;
    }

    public String getDetail() {
        return detail;
    }

    public UUID getAnchorMessageId() {
        return anchorMessageId;
    }

    public boolean isAlsoBlocked() {
        return alsoBlocked;
    }

    public String getSourceSurface() {
        return sourceSurface;
    }

    public Instant getWithdrawnAt() {
        return withdrawnAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the detail: it is what a user typed and this can reach a log line. */
    @Override
    public String toString() {
        return "ReportEntity[id=%s, reason=%s, target=%s/%s, withdrawn=%s]"
                .formatted(id, reason, targetType, targetId, isWithdrawn());
    }
}
