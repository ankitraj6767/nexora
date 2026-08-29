package com.nexora.communities.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * A ban from one community.
 *
 * <h2>Container-scoped, and it must stay that way</h2>
 * This has no effect anywhere else on the platform. A community moderator banning somebody does not suspend
 * their account, does not stop them posting elsewhere, and is not visible to any other community. That is the
 * whole reason community authority is a separate concept from a platform role: a community owner who could
 * exclude somebody from Nexora by banning them from their community would be a platform moderator that nobody
 * appointed.
 *
 * <h2>Separate from membership on purpose</h2>
 * A ban outlives the membership it ended. Somebody who was removed has no {@code ACTIVE} membership row to
 * inspect, so if the ban lived on that row it would vanish exactly when it needs to be checked — at the moment
 * they try to rejoin. Two tables, two questions: "are they in" and "are they barred".
 *
 * <h2>{@link #expiresAt} is evaluated in the query, not in the index</h2>
 * The schema comment says why: an index predicate must be {@code IMMUTABLE} and {@code now()} is not. So the
 * index covers {@code (community_id, user_id, expires_at)} and the filter is applied at query time. A caller
 * that reads a row directly must use {@link #isActive(Instant)} rather than treating the row's existence as
 * the answer.
 */
@Entity
@Table(name = "communities_ban")
@IdClass(BanEntity.Key.class)
public class BanEntity {

    public static final int REASON_MAX = 500;

    @Id
    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /**
     * Why, for the community's own moderators.
     *
     * <p>Never shown to the banned account. A reason written for co-moderators is written candidly, and
     * handing it to the subject would either make it a message to them — changing what gets written — or leak a
     * reporter's identity. The subject is told they are banned, which is the fact that affects them.
     */
    @Column(name = "reason", length = REASON_MAX)
    private String reason;

    @Column(name = "banned_by", nullable = false)
    private UUID bannedBy;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Null means indefinite. A time-boxed ban is the default a moderator should reach for. */
    @Column(name = "expires_at")
    private Instant expiresAt;

    protected BanEntity() {
        // JPA
    }

    private BanEntity(UUID communityId, UUID userId, String reason, UUID bannedBy, Instant createdAt,
                      Instant expiresAt) {
        this.communityId = communityId;
        this.userId = userId;
        this.reason = reason;
        this.bannedBy = bannedBy;
        this.createdAt = createdAt;
        this.expiresAt = expiresAt;
    }

    public static BanEntity of(UUID communityId, UUID userId, String reason, UUID bannedBy,
                               Instant now, Instant expiresAt) {
        return new BanEntity(communityId, userId, reason, bannedBy, now, expiresAt);
    }

    // ------------------------------------------------------------------ transitions

    /**
     * Replaces an existing ban's terms.
     *
     * <p>Used when a moderator re-bans somebody who already has a lapsed row. Updating beats delete-then-insert
     * because the primary key is the pair, so an insert would collide, and because it keeps one row per pair
     * for the moderation log to point at.
     */
    public void renew(String newReason, UUID actorId, Instant now, Instant newExpiresAt) {
        this.reason = newReason;
        this.bannedBy = actorId;
        this.createdAt = now;
        this.expiresAt = newExpiresAt;
    }

    // ------------------------------------------------------------------ queries

    /** Whether this ban is in force at {@code now}. A row with a past expiry is not a ban. */
    public boolean isActive(Instant now) {
        return expiresAt == null || expiresAt.isAfter(now);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getUserId() {
        return userId;
    }

    public String getReason() {
        return reason;
    }

    public UUID getBannedBy() {
        return bannedBy;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    /** Never prints the reason: it is moderator-written text about a person. */
    @Override
    public String toString() {
        return "BanEntity[communityId=%s, userId=%s, expiresAt=%s]"
                .formatted(communityId, userId, expiresAt);
    }

    /** Composite key. Matches {@code communities_ban_pkey (community_id, user_id)}. */
    public static class Key implements Serializable {

        private UUID communityId;
        private UUID userId;

        public Key() {
        }

        public Key(UUID communityId, UUID userId) {
            this.communityId = communityId;
            this.userId = userId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(communityId, key.communityId) && Objects.equals(userId, key.userId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(communityId, userId);
        }
    }
}
