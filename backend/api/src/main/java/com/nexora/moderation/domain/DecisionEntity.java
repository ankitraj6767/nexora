package com.nexora.moderation.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One moderation decision. Append-only.
 *
 * <h2>Nothing here is ever edited or deleted</h2>
 * A correction is a <em>new</em> row pointing at {@link #supersedesDecisionId}; a reversal sets
 * {@link #reversedAt} on the original. Both keep the record of what we decided the first time. That matters
 * because the alternative — updating the row — means an account's enforcement history silently becomes
 * whatever we currently wish it had been, and neither the user nor an auditor can tell that a mistake was
 * made and fixed ({@code MODERATION_SYSTEM.md} §7.1).
 *
 * <h2>{@link #policyRule} is required, and a category is not a rule</h2>
 * The database makes it {@code NOT NULL} and the service refuses a blank one. "Violates our guidelines" is
 * not a decision anybody can appeal against, because there is nothing to argue with. A specific rule gives
 * the user something to dispute and gives the appeal reviewer something to check.
 *
 * <h2>The action ladder is ordered, and the order is the point</h2>
 * {@link Action} runs from {@code NO_ACTION} to {@code PERMANENT_BAN}. Most enforcement should be at the low
 * end: a label or a reach limit is proportionate for most first offences, and a system whose only tools are
 * "nothing" and "ban" will use "nothing" almost always — which reads to the reporter as not caring.
 */
@Entity
@Table(name = "moderation_decision")
public class DecisionEntity {

    /**
     * What was decided.
     *
     * <p>Ordered from least to most severe. {@link #isContentAction()} and {@link #isAccountAction()}
     * distinguish the two axes, because they have different consequences: a content action affects one post,
     * an account action affects a person.
     */
    public enum Action {
        NO_ACTION,
        /** A note to the author explaining the rule. No strike, no restriction. */
        EDUCATIONAL_NOTICE,
        CONTENT_LABEL_SENSITIVE,
        CONTENT_LABEL_AGE_RESTRICTED,
        CONTENT_REACH_LIMIT,
        CONTENT_REMOVAL,
        WARNING,
        FEATURE_RESTRICTION,
        TEMPORARY_SUSPENSION,
        PERMANENT_BAN,
        CLUSTER_ENFORCEMENT,
        COMMUNITY_QUARANTINE,
        COMMUNITY_REMOVAL,
        GEO_RESTRICTION,
        LAW_ENFORCEMENT_REFERRAL;

        public boolean isContentAction() {
            return switch (this) {
                case CONTENT_LABEL_SENSITIVE, CONTENT_LABEL_AGE_RESTRICTED,
                     CONTENT_REACH_LIMIT, CONTENT_REMOVAL, GEO_RESTRICTION -> true;
                default -> false;
            };
        }

        public boolean isAccountAction() {
            return switch (this) {
                case WARNING, FEATURE_RESTRICTION, TEMPORARY_SUSPENSION,
                     PERMANENT_BAN, CLUSTER_ENFORCEMENT -> true;
                default -> false;
            };
        }

        /**
         * Whether this action requires a duration.
         *
         * <p>A temporary suspension with no end is a permanent ban that nobody chose to impose, so the two
         * are kept structurally distinct: this returns true and the service refuses without one.
         */
        public boolean requiresDuration() {
            return this == TEMPORARY_SUSPENSION || this == FEATURE_RESTRICTION;
        }

        /**
         * Whether a second, more senior approver is required.
         *
         * <p>A permanent ban and a law-enforcement referral are the two decisions that are effectively
         * irreversible from the user's point of view, whatever the appeal process says.
         */
        public boolean requiresSeniorApproval() {
            return this == PERMANENT_BAN || this == LAW_ENFORCEMENT_REFERRAL;
        }

        /**
         * The strike weight this action carries by default.
         *
         * <p>{@code EDUCATIONAL_NOTICE} carries none on purpose — the whole point of having it is to be able
         * to tell somebody they broke a rule without starting them down a path to suspension. A ladder where
         * every rung costs a strike is a ladder nobody uses the bottom of.
         */
        public int defaultStrikeWeight(int severity) {
            return switch (this) {
                case NO_ACTION, EDUCATIONAL_NOTICE, CONTENT_LABEL_SENSITIVE,
                     CONTENT_LABEL_AGE_RESTRICTED -> 0;
                case CONTENT_REACH_LIMIT, GEO_RESTRICTION -> 0;
                case CONTENT_REMOVAL, WARNING -> 1;
                case FEATURE_RESTRICTION -> Math.min(2, Math.max(1, severity - 2));
                case TEMPORARY_SUSPENSION -> Math.min(3, Math.max(2, severity - 1));
                case PERMANENT_BAN, CLUSTER_ENFORCEMENT -> 4;
                default -> 0;
            };
        }
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "case_id", nullable = false, updatable = false)
    private UUID caseId;

    @Column(name = "decided_by", nullable = false, updatable = false)
    private UUID decidedBy;

    @Column(name = "action", nullable = false, length = 48, updatable = false)
    private String action;

    @Column(name = "policy_version", nullable = false, updatable = false)
    private int policyVersion;

    /** The specific rule cited. The decision form will not submit without it. */
    @Column(name = "policy_rule", nullable = false, length = 120, updatable = false)
    private String policyRule;

    @Column(name = "rationale", length = 2000, updatable = false)
    private String rationale;

    @Column(name = "duration_seconds", updatable = false)
    private Integer durationSeconds;

    @Column(name = "community_enforcement_version", updatable = false)
    private Short communityEnforcementVersion;

    public static final int OWNER_EXPLANATION_MAX = 1000;
    public static final int OWNER_REMEDIATION_MAX = 500;

    /** Explicit recipient-facing text, never populated from the private rationale. */
    @Column(name = "quarantine_owner_explanation", length = OWNER_EXPLANATION_MAX, updatable = false)
    private String quarantineOwnerExplanation;

    @Column(name = "quarantine_owner_remediation", length = OWNER_REMEDIATION_MAX, updatable = false)
    private String quarantineOwnerRemediation;

    @Column(name = "strike_delta", nullable = false, updatable = false)
    private short strikeDelta;

    @Column(name = "subject_user_id", updatable = false)
    private UUID subjectUserId;

    /*
     * content_refs (jsonb) is deliberately UNMAPPED.
     *
     * Nothing populates it: the content a decision touched is the case's target, which is already on the case.
     * The column exists in the schema for a future decision that spans several pieces of content — a cluster
     * enforcement, say — and mapping it as a String now would be actively harmful rather than merely unused,
     * because Hibernate sends a String to a jsonb column as varchar and PostgreSQL refuses the insert. That
     * failure took the whole decision path down with it, which is how this comment came to exist.
     *
     * When something needs it, it wants @JdbcTypeCode(SqlTypes.JSON) or an explicit ::jsonb cast, not a plain
     * String mapping.
     */

    @Column(name = "supersedes_decision_id", updatable = false)
    private UUID supersedesDecisionId;

    @Column(name = "reversed_at")
    private Instant reversedAt;

    @Column(name = "reversed_by_appeal_id")
    private UUID reversedByAppealId;

    @Column(name = "confirmed_by")
    private UUID confirmedBy;

    @Column(name = "confirmed_at")
    private Instant confirmedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected DecisionEntity() {
        // JPA
    }

    public DecisionEntity(UUID id, UUID caseId, UUID decidedBy, Action action, int policyVersion,
                          String policyRule, String rationale, Integer durationSeconds,
                          int strikeDelta, UUID subjectUserId, UUID supersedesDecisionId,
                          Instant now) {
        this.id = id;
        this.caseId = caseId;
        this.decidedBy = decidedBy;
        this.action = action.name();
        this.policyVersion = policyVersion;
        this.policyRule = policyRule;
        this.rationale = rationale;
        this.durationSeconds = durationSeconds;
        this.strikeDelta = (short) Math.max(-4, Math.min(4, strikeDelta));
        this.subjectUserId = subjectUserId;
        this.supersedesDecisionId = supersedesDecisionId;
        this.createdAt = now;
    }

    /** Marks only a newly validated quarantine decision, before its first persistence. */
    void markCommunityQuarantineV1(String ownerExplanation, String ownerRemediation) {
        if (getAction() != Action.COMMUNITY_QUARANTINE || communityEnforcementVersion != null
                || subjectUserId == null || strikeDelta != 0
                || !validOwnerText(ownerExplanation, OWNER_EXPLANATION_MAX)
                || !validOwnerText(ownerRemediation, OWNER_REMEDIATION_MAX)
                || !(Integer.valueOf(86400).equals(durationSeconds) || Integer.valueOf(604800).equals(durationSeconds))) {
            throw new IllegalStateException("Invalid community quarantine decision");
        }
        communityEnforcementVersion = 1;
        quarantineOwnerExplanation = ownerExplanation;
        quarantineOwnerRemediation = ownerRemediation;
    }

    static boolean validOwnerText(String value, int max) {
        return value != null && !value.isBlank() && value.length() <= max && value.equals(value.strip());
    }

    public boolean hasCompleteQuarantineOwnerNotice() {
        return isCommunityQuarantineV1()
                && validOwnerText(quarantineOwnerExplanation, OWNER_EXPLANATION_MAX)
                && validOwnerText(quarantineOwnerRemediation, OWNER_REMEDIATION_MAX);
    }

    public String getQuarantineOwnerExplanation() {
        return quarantineOwnerExplanation;
    }

    public String getQuarantineOwnerRemediation() {
        return quarantineOwnerRemediation;
    }

    public boolean isCommunityQuarantineV1() {
        return getAction() == Action.COMMUNITY_QUARANTINE && Short.valueOf((short) 1).equals(communityEnforcementVersion);
    }

    public boolean isLegacyUnsupportedQuarantine() {
        return getAction() == Action.COMMUNITY_QUARANTINE && !isCommunityQuarantineV1();
    }

    public boolean requiresConfirmation() {
        return getAction().requiresSeniorApproval() || isCommunityQuarantineV1();
    }

    public Instant getConfirmedAt() {
        return confirmedAt;
    }

    /**
     * Marks the decision reversed by a successful appeal.
     *
     * <p>The row stays. An account's history keeps the fact that we enforced and then reversed, which is what
     * lets a reversal rate be measured — and a reversal rate that cannot be measured is a quality signal
     * nobody is accountable for.
     */
    public void reverse(UUID appealId, Instant now) {
        this.reversedAt = now;
        this.reversedByAppealId = appealId;
    }

    /**
     * Records the second approver.
     *
     * <p>Required within four hours for child-safety and terrorism decisions <em>whatever the outcome</em>. A
     * wrong {@code NO_ACTION} in those categories is at least as serious as a wrong removal, so confirmation
     * is not reserved for the punitive direction.
     */
    public void confirm(UUID confirmerId, Instant now) {
        this.confirmedBy = confirmerId;
        this.confirmedAt = now;
    }

    public boolean isReversed() {
        return reversedAt != null;
    }

    public boolean isConfirmed() {
        return confirmedAt != null;
    }

    public UUID getId() {
        return id;
    }

    public UUID getCaseId() {
        return caseId;
    }

    public UUID getDecidedBy() {
        return decidedBy;
    }

    public Action getAction() {
        return Action.valueOf(action);
    }

    public int getPolicyVersion() {
        return policyVersion;
    }

    public String getPolicyRule() {
        return policyRule;
    }

    public String getRationale() {
        return rationale;
    }

    public Integer getDurationSeconds() {
        return durationSeconds;
    }

    public int getStrikeDelta() {
        return strikeDelta;
    }

    public UUID getSubjectUserId() {
        return subjectUserId;
    }

    public UUID getSupersedesDecisionId() {
        return supersedesDecisionId;
    }

    public Instant getReversedAt() {
        return reversedAt;
    }

    public UUID getConfirmedBy() {
        return confirmedBy;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the rationale: it is staff prose about a user and can reach a log line. */
    @Override
    public String toString() {
        return "DecisionEntity[id=%s, case=%s, action=%s, rule=%s, reversed=%s]"
                .formatted(id, caseId, action, policyRule, isReversed());
    }
}
