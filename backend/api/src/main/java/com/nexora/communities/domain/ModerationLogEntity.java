package com.nexora.communities.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One entry in a community's own moderation log, visible to that community's moderators.
 *
 * <h2>This is not {@code security_audit_event}, and the difference matters</h2>
 * The platform audit trail is hash-chained, append-only at four layers, and records staff acting on the
 * platform. This is a work log for a handful of volunteers moderating one community. It answers "who removed
 * that member and why" for the people who need to coordinate with each other.
 *
 * <p>Because of that, it carries no chain and no tamper-evidence, and it must never be cited as evidence in a
 * platform enforcement decision. Treating a community-writable log as an audit trail would let a community
 * owner write their own exculpatory history. Where a community action needs platform-grade auditing — a staff
 * quarantine, for instance — the platform trail is what records it.
 *
 * <h2>Why it exists at all</h2>
 * The schema comment states it plainly: without a shared log, co-moderators duplicate work and members accuse
 * them of acting arbitrarily. Both of those are how volunteer moderation teams fall apart, and neither is
 * fixed by better intentions.
 */
@Entity
@Table(name = "communities_moderation_log")
public class ModerationLogEntity {

    public static final int REASON_MAX = 500;

    /**
     * What happened.
     *
     * <p>A closed set in code rather than free text, so the log is filterable and so a client can render a
     * phrase for each. The column is {@code varchar(48)} with no check constraint, which means a future action
     * needs no migration — but adding one here rather than passing a string at the call site is what stops the
     * log accumulating six spellings of "removed member".
     */
    public enum Action {
        MEMBER_REMOVED,
        MEMBER_BANNED,
        MEMBER_UNBANNED,
        ROLE_ASSIGNED,
        JOIN_REQUEST_APPROVED,
        JOIN_REQUEST_DENIED,
        RULE_ADDED,
        RULE_UPDATED,
        RULE_REMOVED,
        ANNOUNCEMENT_POSTED,
        ANNOUNCEMENT_REMOVED,
        SETTINGS_UPDATED,
        OWNERSHIP_TRANSFERRED,
        /** A moderator pinned a post to the top of the community (V1063). Recorded by {@code posts}. */
        POST_PINNED,
        /** A moderator unpinned a post. */
        POST_UNPINNED,
        /**
         * A moderator removed a published post from the community (V1078). Recorded by {@code posts}; the reason is
         * the removal reason plus the moderator's optional note.
         */
        POST_REMOVED
    }

    /** What the action was aimed at, for rendering and filtering. */
    public enum TargetType {
        MEMBER, JOIN_REQUEST, RULE, ANNOUNCEMENT, COMMUNITY,
        /** A post in the community, by id. The row itself belongs to {@code posts}. */
        POST
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    @Column(name = "actor_id", nullable = false, updatable = false)
    private UUID actorId;

    @Column(name = "action", nullable = false, length = 48, updatable = false)
    private String action;

    @Column(name = "target_type", length = 24, updatable = false)
    private String targetType;

    @Column(name = "target_id", updatable = false)
    private UUID targetId;

    /**
     * Optional moderator-written note.
     *
     * <p>Written for co-moderators and never shown to the subject, the same rule as a ban reason. A note the
     * subject will read is a different document from a note to a colleague, and mixing the two audiences means
     * getting one of them wrong.
     */
    @Column(name = "reason", length = REASON_MAX, updatable = false)
    private String reason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ModerationLogEntity() {
        // JPA
    }

    private ModerationLogEntity(UUID id, UUID communityId, UUID actorId, Action action,
                                TargetType targetType, UUID targetId, String reason, Instant createdAt) {
        this.id = id;
        this.communityId = communityId;
        this.actorId = actorId;
        this.action = action.name();
        this.targetType = targetType == null ? null : targetType.name();
        this.targetId = targetId;
        this.reason = reason;
        this.createdAt = createdAt;
    }

    public static ModerationLogEntity of(UUID id, UUID communityId, UUID actorId, Action action,
                                         TargetType targetType, UUID targetId, String reason,
                                         Instant now) {
        return new ModerationLogEntity(id, communityId, actorId, action, targetType, targetId, reason, now);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getActorId() {
        return actorId;
    }

    public Action getAction() {
        return Action.valueOf(action);
    }

    public TargetType getTargetType() {
        return targetType == null ? null : TargetType.valueOf(targetType);
    }

    public UUID getTargetId() {
        return targetId;
    }

    public String getReason() {
        return reason;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the reason: it is moderator-written text about a person. */
    @Override
    public String toString() {
        return "ModerationLogEntity[id=%s, communityId=%s, action=%s, targetId=%s]"
                .formatted(id, communityId, action, targetId);
    }
}
