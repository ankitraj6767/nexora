package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * A moderation case: one thing to decide about, however many reports produced it.
 *
 * <h2>Reports join a case; they do not each create one</h2>
 * Ten people reporting the same post is one decision, not ten. Conflating them would mean ten reviewers
 * could each look at the same content, nine of them wasting their time, and the tenth possibly reaching a
 * different conclusion from the others. {@link #distinctReporters} counts <b>reporters</b> rather than
 * reports for the same reason in miniature: one person reporting the same thing ten times must not inflate
 * the priority of anything.
 *
 * <h2>The lock is a token, not a flag</h2>
 * {@link #lockToken} must be presented with a decision. A boolean "locked" flag would let a reviewer whose
 * lock had expired — who had been looking at a stale page for twenty minutes while somebody else worked the
 * case — submit a decision anyway. With a token, the stale submission returns {@code 409 CASE_LOCKED} and the
 * reviewer is told to reload rather than silently overwriting a colleague's work.
 *
 * <h2>{@code IMMEDIATE} escalation skips triage entirely</h2>
 * For child safety and terrorism the case bypasses queue ordering and is never scored. That is deliberate
 * asymmetry: a triage score is a heuristic, and a heuristic that could <em>lower</em> the priority of a
 * child-safety report is a defect with no acceptable failure mode. The flag is set from a compiled constant
 * on {@link ReportReason} rather than from policy data, so a configuration change cannot turn it off.
 */
@Entity
@Table(name = "moderation_case")
public class CaseEntity {

    public enum Status {
        OPEN, IN_REVIEW, DECIDED, CLOSED, REOPENED;

        /** Whether a reviewer may claim this. */
        public boolean isClaimable() {
            return this == OPEN || this == REOPENED;
        }
    }

    public enum Escalation {
        NONE, IMMEDIATE
    }

    public enum SourceType {
        USER_REPORT, SYSTEM_DETECTOR, COMMUNITY_ESCALATION, STAFF_RAISED, LEGAL_NOTICE
    }

    /** How long a claim is held before the reaper releases it. */
    public static final Duration LOCK_DURATION = Duration.ofMinutes(20);

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "reason", nullable = false, length = 48)
    private String reason;

    @Column(name = "severity", nullable = false)
    private short severity;

    @Column(name = "queue_name", nullable = false, length = 48)
    private String queueName;

    @Column(name = "priority_score", nullable = false)
    private short priorityScore;

    @Column(name = "escalation_flag", nullable = false, length = 16)
    private String escalationFlag = Escalation.NONE.name();

    @Column(name = "status", nullable = false, length = 16)
    private String status = Status.OPEN.name();

    /** The account the case is about. Null for a case about content with no resolvable author. */
    @Column(name = "subject_user_id")
    private UUID subjectUserId;

    @Column(name = "target_type", length = 24)
    private String targetType;

    @Column(name = "target_id")
    private UUID targetId;

    @Column(name = "community_id")
    private UUID communityId;

    @Column(name = "distinct_reporters", nullable = false)
    private int distinctReporters = 1;

    @Column(name = "source_type", nullable = false, length = 24)
    private String sourceType = SourceType.USER_REPORT.name();

    @Column(name = "reported_conversation_id")
    private UUID reportedConversationId;

    @Column(name = "evidence_from")
    private Instant evidenceFrom;

    @Column(name = "evidence_to")
    private Instant evidenceTo;

    @Column(name = "assignee_id")
    private UUID assigneeId;

    @Column(name = "locked_at")
    private Instant lockedAt;

    @Column(name = "lock_expires_at")
    private Instant lockExpiresAt;

    @Column(name = "lock_token")
    private UUID lockToken;

    @Column(name = "sla_deadline", nullable = false)
    private Instant slaDeadline;

    @Column(name = "minimum_role", nullable = false, length = 32)
    private String minimumRole = "MODERATOR";

    @Column(name = "policy_version")
    private Integer policyVersion;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "decided_at")
    private Instant decidedAt;

    @Column(name = "closed_at")
    private Instant closedAt;

    protected CaseEntity() {
        // JPA
    }

    private CaseEntity(UUID id, ReportReason reason, int severity, String queueName,
                       Escalation escalation, SourceType sourceType, UUID subjectUserId,
                       String targetType, UUID targetId, String minimumRole,
                       int policyVersion, Instant now, Instant slaDeadline) {
        this.id = id;
        this.reason = reason.name();
        this.severity = (short) severity;
        this.queueName = queueName;
        this.escalationFlag = escalation.name();
        this.sourceType = sourceType.name();
        this.subjectUserId = subjectUserId;
        this.targetType = targetType;
        this.targetId = targetId;
        this.minimumRole = minimumRole;
        this.policyVersion = policyVersion;
        this.createdAt = now;
        this.slaDeadline = slaDeadline;
        this.status = Status.OPEN.name();
        this.distinctReporters = 1;
    }

    public static CaseEntity open(UUID id, ReportReason reason, PolicyCatalogue.ReasonPolicy policy,
                                  SourceType sourceType, UUID subjectUserId, String targetType,
                                  UUID targetId, String minimumRole, int policyVersion, Instant now) {
        return new CaseEntity(
                id,
                reason,
                policy.severity(),
                policy.queueName(),
                reason.isImmediateEscalation() ? Escalation.IMMEDIATE : Escalation.NONE,
                sourceType,
                subjectUserId,
                targetType,
                targetId,
                minimumRole,
                policyVersion,
                now,
                now.plus(policy.sla()));
    }

    // ------------------------------------------------------------------ transitions

    /**
     * Records another distinct reporter, escalating the case if the new report is more serious.
     *
     * <p>A post first reported as spam and then as a violent threat is a violent-threat case. Three things
     * change when severity rises, and all three are needed:
     *
     * <ul>
     *   <li><b>Severity</b>, which is what a reviewer sees and what the priority score is built from.</li>
     *   <li><b>The SLA deadline</b>, tightened to the more serious reason's.</li>
     *   <li><b>The queue</b>, and this is the one that is easy to miss. Tightening the deadline without
     *       re-routing leaves a two-hour case sitting in a queue that moderators work oldest-first against a
     *       two-day SLA — so the deadline is guaranteed to breach and the tightening accomplished nothing but a
     *       worse SLA statistic. The smoke suite found exactly this: the case was correctly severity 4 and
     *       correctly unclaimable from {@code SEV_HIGH}.</li>
     * </ul>
     *
     * <p>The <b>reason</b> is deliberately not overwritten. It drives the reviewer's rule citation and must
     * reflect what was actually first reported; severity, deadline and queue drive scheduling and should
     * reflect the worst claim. Every individual report keeps its own reason on
     * {@link ReportEntity} regardless, so nothing is lost.
     *
     * @param newQueueName  where the more serious reason routes, or the current queue when it is no worse
     * @param newMinimumRole the reviewer floor the new queue requires
     */
    public void addReporter(int newSeverity, Duration newSla, String newQueueName,
                            String newMinimumRole, Instant now) {
        this.distinctReporters++;
        if (newSeverity <= this.severity) {
            return;
        }

        this.severity = (short) newSeverity;

        Instant tightened = now.plus(newSla);
        if (tightened.isBefore(this.slaDeadline)) {
            this.slaDeadline = tightened;
        }

        if (newQueueName != null && !newQueueName.equals(this.queueName)) {
            this.queueName = newQueueName;
            this.minimumRole = newMinimumRole == null ? this.minimumRole : newMinimumRole;
            // Return it to the queue. A case that has just become more serious should not stay assigned to
            // whoever picked it up as a low-severity one — they may not have the permissions the new action
            // needs, and the ladder should never put somebody in that position.
            if (Status.IN_REVIEW.name().equals(this.status)) {
                release();
            }
        }
    }

    public void setPriorityScore(int score) {
        this.priorityScore = (short) Math.max(0, Math.min(100, score));
    }

    /**
     * Claims the case for a reviewer, minting a fresh lock token.
     *
     * <p>A new token on every claim, including a re-claim by the same person. Reusing one would let a
     * decision page loaded before a release-and-reclaim submit against the new claim, which is the exact
     * stale-write the token exists to prevent.
     */
    public UUID claim(UUID reviewerId, Instant now) {
        this.assigneeId = reviewerId;
        this.lockedAt = now;
        this.lockExpiresAt = now.plus(LOCK_DURATION);
        this.lockToken = com.nexora.platform.id.Uuid7.generate();
        this.status = Status.IN_REVIEW.name();
        return this.lockToken;
    }

    /**
     * Releases the claim and returns the case to its queue.
     *
     * <p>Clears all three lock columns together, because the schema's
     * {@code moderation_case_lock_consistency} check requires them to be all-null or all-set. That
     * constraint exists so a half-released lock — an assignee with no expiry — cannot become a case nothing
     * will ever reclaim.
     */
    public void release() {
        this.assigneeId = null;
        this.lockedAt = null;
        this.lockExpiresAt = null;
        this.lockToken = null;
        this.status = Status.OPEN.name();
    }

    public void escalate(String newQueueName, String newMinimumRole) {
        this.queueName = newQueueName;
        this.minimumRole = newMinimumRole;
        // Escalation returns the case to the queue: the point is to get different eyes on it, and leaving it
        // claimed by the person who escalated would defeat that.
        release();
    }

    public void markDecided(Instant now) {
        this.status = Status.DECIDED.name();
        this.decidedAt = now;
        this.assigneeId = null;
        this.lockedAt = null;
        this.lockExpiresAt = null;
        this.lockToken = null;
    }

    public void close(Instant now) {
        this.status = Status.CLOSED.name();
        this.closedAt = now;
    }

    /** Reopens a decided case, for an appeal that found new information. */
    public void reopen() {
        this.status = Status.REOPENED.name();
        this.decidedAt = null;
        this.closedAt = null;
    }

    // ------------------------------------------------------------------ queries

    /**
     * Whether a presented token still holds the lock.
     *
     * <p>Checks the token <em>and</em> the expiry. A token that matches an expired lock is still stale: the
     * reaper may not have run yet, but the reviewer's twenty minutes are up and somebody else could already
     * be looking.
     */
    public boolean holdsLock(UUID presentedToken, UUID reviewerId, Instant now) {
        return lockToken != null
                && lockToken.equals(presentedToken)
                && reviewerId.equals(assigneeId)
                && lockExpiresAt != null
                && lockExpiresAt.isAfter(now);
    }

    public boolean isLockExpired(Instant now) {
        return lockExpiresAt != null && !lockExpiresAt.isAfter(now);
    }

    public boolean isOverdue(Instant now) {
        return slaDeadline.isBefore(now);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public ReportReason getReason() {
        return ReportReason.valueOf(reason);
    }

    public int getSeverity() {
        return severity;
    }

    public String getQueueName() {
        return queueName;
    }

    public int getPriorityScore() {
        return priorityScore;
    }

    public Escalation getEscalation() {
        return Escalation.valueOf(escalationFlag);
    }

    public Status getStatus() {
        return Status.valueOf(status);
    }

    public UUID getSubjectUserId() {
        return subjectUserId;
    }

    public String getTargetType() {
        return targetType;
    }

    public UUID getTargetId() {
        return targetId;
    }

    /** For a conversation report: the conversation the reported message is in. */
    public UUID getReportedConversationId() {
        return reportedConversationId;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public int getDistinctReporters() {
        return distinctReporters;
    }

    public SourceType getSourceType() {
        return SourceType.valueOf(sourceType);
    }

    public UUID getAssigneeId() {
        return assigneeId;
    }

    public Instant getLockExpiresAt() {
        return lockExpiresAt;
    }

    public UUID getLockToken() {
        return lockToken;
    }

    public Instant getSlaDeadline() {
        return slaDeadline;
    }

    public String getMinimumRole() {
        return minimumRole;
    }

    public Integer getPolicyVersion() {
        return policyVersion;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDecidedAt() {
        return decidedAt;
    }

    @Override
    public String toString() {
        return "CaseEntity[id=%s, reason=%s, sev=%d, queue=%s, status=%s]"
                .formatted(id, reason, severity, queueName, status);
    }
}
