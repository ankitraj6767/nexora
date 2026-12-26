package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * The account-level record of an enforcement, as the user sees it.
 *
 * <h2>Why this exists alongside {@link DecisionEntity}</h2>
 * They look redundant and are not. A decision is the internal record: who decided, which policy version,
 * which rule, what rationale, what strike delta. This is the <em>notice</em> — what the account holder is
 * told, when their restriction ends, and whether they can appeal.
 *
 * <p>Keeping them apart means the user-facing surface can be built from a table that contains nothing a user
 * should not see. A reviewer's private rationale and the identity of the reviewer are on the decision, and
 * there is no code path that could accidentally render them into an account-status response, because they are
 * not in the type it is built from.
 *
 * <h2>{@link #appealable}</h2>
 * Almost everything is. The exceptions are containment that carries no penalty (nothing to appeal) and
 * decisions arising from a legal order, where the remedy is with the issuing authority rather than with us —
 * and the notice says so rather than offering an appeal that would go nowhere.
 */
@Entity
@Table(name = "moderation_enforcement")
public class EnforcementEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "decision_id", updatable = false)
    private UUID decisionId;

    @Column(name = "action", nullable = false, length = 48, updatable = false)
    private String action;

    @Column(name = "reason", nullable = false, length = 48, updatable = false)
    private String reason;

    @Column(name = "policy_rule", nullable = false, length = 120, updatable = false)
    private String policyRule;

    /** Absolute, so the notice can show the user's own local time rather than "in about a day". */
    @Column(name = "quarantine_community_id", updatable = false)
    private UUID quarantineCommunityId;

    @Column(name = "quarantine_owner_explanation", length = DecisionEntity.OWNER_EXPLANATION_MAX, updatable = false)
    private String quarantineOwnerExplanation;

    @Column(name = "quarantine_owner_remediation", length = DecisionEntity.OWNER_REMEDIATION_MAX, updatable = false)
    private String quarantineOwnerRemediation;

    @Column(name = "expires_at")
    private Instant expiresAt;

    @Column(name = "notice_sent_at")
    private Instant noticeSentAt;

    @Column(name = "appealable", nullable = false)
    private boolean appealable = true;

    @Column(name = "reversed_at")
    private Instant reversedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected EnforcementEntity() {
        // JPA
    }

    public EnforcementEntity(UUID id, UUID userId, UUID decisionId,
                             DecisionEntity.Action action, ReportReason reason, String policyRule,
                             Instant expiresAt, boolean appealable, Instant now) {
        this.id = id;
        this.userId = userId;
        this.decisionId = decisionId;
        this.action = action.name();
        this.reason = reason.name();
        this.policyRule = policyRule;
        this.expiresAt = expiresAt;
        this.appealable = appealable;
        this.createdAt = now;
    }

    /** Copy only the separately approved owner-facing text into the owner's immutable notice. */
    void attachCommunityQuarantineNotice(UUID communityId, String ownerExplanation, String ownerRemediation) {
        if (getAction() != DecisionEntity.Action.COMMUNITY_QUARANTINE || communityId == null
                || quarantineCommunityId != null
                || !DecisionEntity.validOwnerText(ownerExplanation, DecisionEntity.OWNER_EXPLANATION_MAX)
                || !DecisionEntity.validOwnerText(ownerRemediation, DecisionEntity.OWNER_REMEDIATION_MAX)) {
            throw new IllegalStateException("Invalid community quarantine owner notice");
        }
        quarantineCommunityId = communityId;
        quarantineOwnerExplanation = ownerExplanation;
        quarantineOwnerRemediation = ownerRemediation;
    }

    public UUID getQuarantineCommunityId() { return quarantineCommunityId; }
    public String getQuarantineOwnerExplanation() { return quarantineOwnerExplanation; }
    public String getQuarantineOwnerRemediation() { return quarantineOwnerRemediation; }

    /**
     * Records that the account holder has been told.
     *
     * <p>Tracked separately from creation because enforcing without notifying is the failure people
     * experience as "my account just stopped working". A row with a null {@code noticeSentAt} is an
     * enforcement somebody has not been told about, which is a queryable defect rather than an invisible one.
     */
    public void markNoticeSent(Instant now) {
        if (this.noticeSentAt == null) {
            this.noticeSentAt = now;
        }
    }

    public void reverse(Instant now) {
        if (this.reversedAt == null) {
            this.reversedAt = now;
        }
    }

    public boolean isReversed() {
        return reversedAt != null;
    }

    public boolean isActiveAt(Instant when) {
        if (reversedAt != null) {
            return false;
        }
        return expiresAt == null || expiresAt.isAfter(when);
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public UUID getDecisionId() {
        return decisionId;
    }

    public DecisionEntity.Action getAction() {
        return DecisionEntity.Action.valueOf(action);
    }

    public ReportReason getReason() {
        return ReportReason.valueOf(reason);
    }

    public String getPolicyRule() {
        return policyRule;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getNoticeSentAt() {
        return noticeSentAt;
    }

    public boolean isAppealable() {
        return appealable;
    }

    public Instant getReversedAt() {
        return reversedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "EnforcementEntity[user=%s, action=%s, reason=%s, expires=%s]"
                .formatted(userId, action, reason, expiresAt);
    }
}
