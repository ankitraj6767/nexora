package com.nexora.messaging.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * A report about a conversation, and the evidence window it fixes.
 *
 * <p>This row is the <b>only</b> path by which message content can ever become visible to staff. No role grants
 * it — not {@code MODERATOR}, not {@code ADMIN}, and explicitly not {@code SUPER_ADMIN}, which
 * {@code RolePermissions} denies {@code moderation:message:read:case} for exactly this reason. Break-glass
 * restores platform function; it is not an investigation tool.
 *
 * <h2>The window is computed here, once, and cannot be widened</h2>
 * {@link #evidenceFrom}/{@link #evidenceTo} are written at report time and never updated. {@code MessageAccess
 * .evidenceFor} takes a report id rather than a window precisely so that there is no parameter through which a
 * reviewer could widen it — the control is structural, not a rule somebody has to remember.
 *
 * <p>{@link #evidenceTo} is capped at the report timestamp, so messages sent <em>after</em> the report are never
 * included. A conversation report is not a wiretap. Widening a window requires {@code TRUST_SAFETY_ADMIN}
 * approval and a new row, which is a new evidence record with its own audit trail.
 */
@Entity
@Table(name = "messaging_conversation_report")
public class ConversationReportEntity {

    /**
     * How far back from the anchor the window reaches.
     *
     * <p>Twenty-four hours. Long enough to contain the exchange somebody is reporting — harassment is rarely a
     * single message, and a reviewer shown one line out of context routinely reaches the wrong decision. Short
     * enough that a report about yesterday does not hand over a year of somebody's private conversation.
     */
    public static final Duration LOOKBACK = Duration.ofHours(24);

    /**
     * How far forward from the anchor, still bounded by the report time.
     *
     * <p>One hour, because the reply to an abusive message is often the evidence that it landed, and it arrives
     * after the message being reported.
     */
    public static final Duration LOOKAHEAD = Duration.ofHours(1);

    /** Hard ceiling on messages in a window, regardless of how quiet the period was. */
    public static final short DEFAULT_CAP = 50;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "conversation_id", nullable = false, updatable = false)
    private UUID conversationId;

    @Column(name = "reporter_id", nullable = false, updatable = false)
    private UUID reporterId;

    /** Who the report is about. Null in a group where the reporter did not name one. */
    @Column(name = "reported_user_id", updatable = false)
    private UUID reportedUserId;

    @Column(name = "anchor_message_id", nullable = false, updatable = false)
    private UUID anchorMessageId;

    @Column(name = "reason", nullable = false, length = 48, updatable = false)
    private String reason;

    @Column(name = "detail", length = 2000, updatable = false)
    private String detail;

    @Column(name = "evidence_from", nullable = false, updatable = false)
    private Instant evidenceFrom;

    @Column(name = "evidence_to", nullable = false, updatable = false)
    private Instant evidenceTo;

    @Column(name = "message_cap", nullable = false, updatable = false)
    private short messageCap = DEFAULT_CAP;

    /** Linked once the moderation case exists. The only mutable column. */
    @Column(name = "case_id")
    private UUID caseId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ConversationReportEntity() {
        // JPA
    }

    private ConversationReportEntity(UUID id, UUID conversationId, UUID reporterId, UUID reportedUserId,
                                     UUID anchorMessageId, String reason, String detail,
                                     Instant evidenceFrom, Instant evidenceTo, Instant createdAt) {
        this.id = id;
        this.conversationId = conversationId;
        this.reporterId = reporterId;
        this.reportedUserId = reportedUserId;
        this.anchorMessageId = anchorMessageId;
        this.reason = reason;
        this.detail = detail;
        this.evidenceFrom = evidenceFrom;
        this.evidenceTo = evidenceTo;
        this.messageCap = DEFAULT_CAP;
        this.createdAt = createdAt;
    }

    /**
     * Opens a report and fixes its window in the same call.
     *
     * <p>The window is derived from the anchor message's timestamp, not from the report time, so reporting an old
     * message produces a window around <em>that message</em> rather than around now. Both bounds are clamped:
     * the lower to the conversation's first message so the window cannot precede the conversation, and the upper
     * to the report time so nothing subsequent is captured.
     *
     * @param anchorSentAt        when the reported message was sent
     * @param conversationStarted the conversation's first message time, used as the floor
     */
    public static ConversationReportEntity open(UUID id, UUID conversationId, UUID reporterId,
                                               UUID reportedUserId, UUID anchorMessageId,
                                               String reason, String detail,
                                               Instant anchorSentAt, Instant conversationStarted,
                                               Instant now) {
        Instant from = anchorSentAt.minus(LOOKBACK);
        if (conversationStarted != null && from.isBefore(conversationStarted)) {
            from = conversationStarted;
        }
        Instant to = anchorSentAt.plus(LOOKAHEAD);
        if (to.isAfter(now)) {
            to = now;
        }
        if (!to.isAfter(from)) {
            // The database CHECK requires evidence_to > evidence_from. Reachable when the anchor is in the
            // future relative to `now` because of clock skew between instances, which is rare and must not
            // produce a constraint violation on a report somebody is trying to file.
            to = from.plusSeconds(1);
        }
        return new ConversationReportEntity(id, conversationId, reporterId, reportedUserId,
                anchorMessageId, reason, detail, from, to, now);
    }

    public void attachCase(UUID caseId) {
        this.caseId = caseId;
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getConversationId() {
        return conversationId;
    }

    public UUID getReporterId() {
        return reporterId;
    }

    public UUID getReportedUserId() {
        return reportedUserId;
    }

    public UUID getAnchorMessageId() {
        return anchorMessageId;
    }

    public String getReason() {
        return reason;
    }

    public String getDetail() {
        return detail;
    }

    public Instant getEvidenceFrom() {
        return evidenceFrom;
    }

    public Instant getEvidenceTo() {
        return evidenceTo;
    }

    public short getMessageCap() {
        return messageCap;
    }

    public UUID getCaseId() {
        return caseId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the detail: it is free text somebody wrote about being harassed. */
    @Override
    public String toString() {
        return "ConversationReportEntity[id=%s, conversationId=%s, reason=%s, window=%s..%s]"
                .formatted(id, conversationId, reason, evidenceFrom, evidenceTo);
    }
}
