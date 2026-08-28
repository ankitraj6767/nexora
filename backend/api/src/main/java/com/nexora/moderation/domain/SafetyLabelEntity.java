package com.nexora.moderation.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A safety label on a piece of content. Read by the visibility evaluator's final stage.
 *
 * <h2>{@code PENDING_REVIEW} is containment, not a decision</h2>
 * It is applied automatically for immediate-escalation categories, before any human has looked. That
 * distinction carries real weight: containment hides content while somebody checks, costs the author no
 * strike, and is removed with no record against them if the report was wrong. Treating it as a decision
 * would mean every false report on a severity-5 category produced a punishment.
 *
 * <p>{@code REMOVED} is the opposite — it is the outcome of a decision, and the content stays soft-deleted
 * behind it so a successful appeal has something to restore.
 *
 * <h2>Why labels live here and not on the content</h2>
 * A boolean on {@code posts_post} would be simpler and would put moderation state inside the module that
 * owns the content, which means every content module would need to understand enforcement. A separate table
 * keyed by {@code (content_type, content_id)} lets one evaluator stage apply to posts, comments, messages and
 * stories without any of them knowing what a label is.
 *
 * <p>The partial unique index on {@code (content_type, content_id) WHERE removed_at IS NULL} is what makes
 * "at most one active label" a database guarantee rather than an application convention.
 */
@Entity
@Table(name = "moderation_safety_label")
public class SafetyLabelEntity {

    public enum LabelType {
        /** Shown behind an interstitial the viewer can click through. */
        SENSITIVE,
        /** Hidden from accounts we do not believe to be adults. */
        AGE_RESTRICTED,
        /** Withheld in specific regions, for a legal order. */
        GEO_BLOCKED,
        /** The outcome of a removal decision. */
        REMOVED,
        /** Containment while a human looks. Not a decision, and carries no strike. */
        PENDING_REVIEW;

        /** Whether this label makes content invisible rather than merely gated. */
        public boolean hidesContent() {
            return this == REMOVED || this == PENDING_REVIEW;
        }

        /** Whether a viewer can choose to see through it. */
        public boolean isInterstitial() {
            return this == SENSITIVE;
        }
    }

    public enum ContentType {
        POST, COMMENT, MESSAGE, STORY, SHORT_VIDEO, PROFILE, COMMUNITY, PAGE
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "content_type", nullable = false, length = 24, updatable = false)
    private String contentType;

    @Column(name = "content_id", nullable = false, updatable = false)
    private UUID contentId;

    @Column(name = "label_type", nullable = false, length = 24)
    private String labelType;

    @Column(name = "reason", length = 200)
    private String reason;

    @Column(name = "case_id")
    private UUID caseId;

    @Column(name = "applied_by")
    private UUID appliedBy;

    @Column(name = "applied_at", nullable = false, updatable = false)
    private Instant appliedAt;

    @Column(name = "removed_at")
    private Instant removedAt;

    @Column(name = "removed_by")
    private UUID removedBy;

    protected SafetyLabelEntity() {
        // JPA
    }

    public SafetyLabelEntity(UUID id, ContentType contentType, UUID contentId, LabelType labelType,
                             String reason, UUID caseId, UUID appliedBy, Instant now) {
        this.id = id;
        this.contentType = contentType.name();
        this.contentId = contentId;
        this.labelType = labelType.name();
        this.reason = reason;
        this.caseId = caseId;
        this.appliedBy = appliedBy;
        this.appliedAt = now;
    }

    /**
     * Replaces this label's type in place.
     *
     * <p>Used when containment becomes a decision — {@code PENDING_REVIEW} turning into {@code REMOVED} or
     * being lifted. Mutating rather than inserting because the partial unique index permits exactly one
     * active label per content, so an insert would need a delete first and a crash between the two would
     * leave the content unlabelled.
     */
    public void changeTypeTo(LabelType newType, String newReason, UUID actorId) {
        this.labelType = newType.name();
        this.reason = newReason;
        this.appliedBy = actorId;
    }

    /**
     * Lifts the label.
     *
     * <p>Marks rather than deletes: "we hid this and then decided we should not have" is a fact worth keeping,
     * and it is what an over-enforcement rate is computed from.
     */
    public void lift(UUID actorId, Instant now) {
        if (this.removedAt == null) {
            this.removedAt = now;
            this.removedBy = actorId;
        }
    }

    public boolean isActive() {
        return removedAt == null;
    }

    public UUID getId() {
        return id;
    }

    public ContentType getContentType() {
        return ContentType.valueOf(contentType);
    }

    public UUID getContentId() {
        return contentId;
    }

    public LabelType getLabelType() {
        return LabelType.valueOf(labelType);
    }

    public String getReason() {
        return reason;
    }

    public UUID getCaseId() {
        return caseId;
    }

    public Instant getAppliedAt() {
        return appliedAt;
    }

    public Instant getRemovedAt() {
        return removedAt;
    }

    @Override
    public String toString() {
        return "SafetyLabelEntity[%s/%s -> %s, active=%s]"
                .formatted(contentType, contentId, labelType, isActive());
    }
}
