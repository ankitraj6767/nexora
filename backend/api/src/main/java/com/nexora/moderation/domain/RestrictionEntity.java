package com.nexora.moderation.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A capability taken away from an account for a while.
 *
 * <h2>Capability-scoped, and that is the whole design</h2>
 * A comment restriction does not stop posting. A message restriction does not stop reading. The alternative —
 * one "restricted" flag — turns every proportionate response into a partial suspension, so a moderator facing
 * somebody who is abusive in replies but fine elsewhere has to choose between doing nothing and taking away
 * their whole account.
 *
 * <p>Being able to say "you cannot comment for 24 hours" is what makes the ladder in
 * {@link DecisionEntity.Action} usable at its lower rungs.
 *
 * <h2>Absolute expiry, and the enforcement point is the write path</h2>
 * {@link #expiresAt} is a timestamp, not a duration, so a notice can show the user their own local time. And
 * a restriction is checked when the action is attempted, not only lifted by a worker — a worker that has not
 * run yet must not mean a restriction has silently ended, and equally an expired restriction must not still
 * bite because the worker is behind.
 */
@Entity
@Table(name = "moderation_restriction")
public class RestrictionEntity {

    /**
     * What can be taken away.
     *
     * <p>Deliberately does not include reading. Removing somebody's ability to see the platform is a
     * suspension, and it belongs on the account-state ladder where it is visible as one, rather than hidden as
     * a capability restriction.
     */
    public enum Capability {
        POST, COMMENT, MESSAGE, FOLLOW, COMMUNITY_CREATE, STORY, REACT,
        /**
         * The ability to report.
         *
         * <p>Only for demonstrated report abuse, and used rarely: taking away somebody's ability to report is
         * taking away their ability to ask for help, so the bar is a sustained pattern rather than a few
         * wrong reports.
         */
        REPORT
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "capability", nullable = false, length = 32, updatable = false)
    private String capability;

    @Column(name = "decision_id", updatable = false)
    private UUID decisionId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Null means indefinite, which only a permanent ban should produce. */
    @Column(name = "expires_at")
    private Instant expiresAt;

    @Column(name = "lifted_at")
    private Instant liftedAt;

    @Column(name = "lifted_by")
    private UUID liftedBy;

    protected RestrictionEntity() {
        // JPA
    }

    public RestrictionEntity(UUID id, UUID userId, Capability capability, UUID decisionId,
                             Instant now, Instant expiresAt) {
        this.id = id;
        this.userId = userId;
        this.capability = capability.name();
        this.decisionId = decisionId;
        this.createdAt = now;
        this.expiresAt = expiresAt;
    }

    /** Lifted early, by a reviewer or by a successful appeal. */
    public void lift(UUID actorId, Instant now) {
        if (this.liftedAt == null) {
            this.liftedAt = now;
            this.liftedBy = actorId;
        }
    }

    /**
     * Whether this restriction is biting right now.
     *
     * <p>Checks the expiry as well as the lift, so an expired restriction stops applying the moment it expires
     * rather than when a worker gets round to it. The worker exists to keep the table tidy and to send the
     * "you can comment again" notice, not to be the thing that ends the restriction.
     */
    public boolean isActiveAt(Instant when) {
        if (liftedAt != null) {
            return false;
        }
        return expiresAt == null || expiresAt.isAfter(when);
    }

    public boolean hasExpired(Instant when) {
        return liftedAt == null && expiresAt != null && !expiresAt.isAfter(when);
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public Capability getCapability() {
        return Capability.valueOf(capability);
    }

    public UUID getDecisionId() {
        return decisionId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public Instant getLiftedAt() {
        return liftedAt;
    }

    @Override
    public String toString() {
        return "RestrictionEntity[user=%s, capability=%s, expires=%s, lifted=%s]"
                .formatted(userId, capability, expiresAt, liftedAt);
    }
}
