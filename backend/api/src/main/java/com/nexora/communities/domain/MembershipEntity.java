package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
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
 * Membership of a community.
 *
 * <h2>This row is the only thing that grants access to a non-public community</h2>
 * There is no platform role that reads a {@code RESTRICTED} or {@code PRIVATE} community's contents by virtue
 * of being staff. Staff act on <em>reported</em> content through a case's evidence window
 * ({@code MODERATION_SYSTEM.md} §11.2), which is a different path with its own audit trail. A staff account
 * that wants to browse a private community joins it like anybody else, and the roster shows that they did.
 *
 * <h2>{@link #status} rather than deleting the row</h2>
 * Three states, and the third is why this is not a boolean:
 *
 * <ul>
 *   <li>{@code ACTIVE} — a member.</li>
 *   <li>{@code LEFT} — left voluntarily. May rejoin under the community's ordinary join rules.</li>
 *   <li>{@code REMOVED} — removed by a moderator. Also may rejoin, unless separately banned — removal and
 *       banning are deliberately different acts, so a moderator can clear out an inactive account without
 *       permanently excluding them.</li>
 * </ul>
 *
 * Keeping the row is what makes the distinction between "left" and "was removed" available to the next
 * moderator who looks, and it keeps {@code joinedAt} history attributable after somebody leaves.
 *
 * <h2>Rejoining moves {@link #joinedAt} forward</h2>
 * Same rule as a conversation participant, and for the same reason: any content read bounded below by
 * {@code joined_at} must not become readable retrospectively by leaving and rejoining. Nothing reads that
 * bound today — community posts are not wired — so this is a property established before it is relied on,
 * which is the only order in which it is cheap.
 */
@Entity
// Do not overwrite unrelated concurrently committed owner/role/settings columns from a stale snapshot.
@org.hibernate.annotations.DynamicUpdate
@Table(name = "communities_membership")
@IdClass(MembershipEntity.Key.class)
public class MembershipEntity {

    public enum Status {
        ACTIVE, LEFT, REMOVED
    }

    @Id
    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "community_role", nullable = false, length = 16)
    private String communityRole = CommunityRole.MEMBER.name();

    @Column(name = "status", nullable = false, length = 16)
    private String status = Status.ACTIVE.name();

    @Column(name = "joined_at", nullable = false)
    private Instant joinedAt;

    @Column(name = "left_at")
    private Instant leftAt;

    /** Who invited them, when they arrived by invitation. Null for an open join or an approved request. */
    @Column(name = "invited_by")
    private UUID invitedBy;

    protected MembershipEntity() {
        // JPA
    }

    private MembershipEntity(UUID communityId, UUID userId, CommunityRole role, Instant joinedAt,
                             UUID invitedBy) {
        this.communityId = communityId;
        this.userId = userId;
        this.communityRole = role.name();
        this.joinedAt = joinedAt;
        this.invitedBy = invitedBy;
    }

    /** The founder. Exactly one per community, and it matches {@code communities_community.owner_id}. */
    public static MembershipEntity owner(UUID communityId, UUID userId, Instant now) {
        return new MembershipEntity(communityId, userId, CommunityRole.OWNER, now, null);
    }

    public static MembershipEntity member(UUID communityId, UUID userId, Instant now) {
        return new MembershipEntity(communityId, userId, CommunityRole.MEMBER, now, null);
    }

    /** A member who arrived by invitation. {@code invitedBy} is kept for the moderation log's benefit. */
    public static MembershipEntity invited(UUID communityId, UUID userId, UUID inviterId, Instant now) {
        return new MembershipEntity(communityId, userId, CommunityRole.MEMBER, now, inviterId);
    }

    // ------------------------------------------------------------------ transitions

    /** Voluntary departure. */
    public void leave(Instant now) {
        this.status = Status.LEFT.name();
        this.leftAt = now;
    }

    /** Removal by a moderator. Distinct from {@link #leave} so the next reviewer can tell them apart. */
    public void remove(Instant now) {
        this.status = Status.REMOVED.name();
        this.leftAt = now;
    }

    /**
     * Re-admits a former member.
     *
     * <p>Resets the role to {@code MEMBER}. A returning ex-moderator does not get their moderator authority
     * back automatically — it has to be granted again, deliberately, by somebody who can. Restoring it would
     * mean a moderator removed for cause could regain authority by rejoining.
     */
    public void rejoin(Instant now, UUID inviterId) {
        this.status = Status.ACTIVE.name();
        this.leftAt = null;
        this.joinedAt = now;
        this.communityRole = CommunityRole.MEMBER.name();
        this.invitedBy = inviterId;
    }

    public void assignRole(CommunityRole role) {
        this.communityRole = role.name();
    }

    // ------------------------------------------------------------------ queries

    public boolean isActive() {
        return Status.ACTIVE.name().equals(status);
    }

    public boolean canModerate() {
        return isActive() && getCommunityRole().canModerate();
    }

    public boolean canAdminister() {
        return isActive() && getCommunityRole().canAdminister();
    }

    // ------------------------------------------------------------------ accessors

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getUserId() {
        return userId;
    }

    public CommunityRole getCommunityRole() {
        return CommunityRole.valueOf(communityRole);
    }

    public Status getStatus() {
        return Status.valueOf(status);
    }

    public Instant getJoinedAt() {
        return joinedAt;
    }

    public Instant getLeftAt() {
        return leftAt;
    }

    public UUID getInvitedBy() {
        return invitedBy;
    }

    @Override
    public String toString() {
        return "MembershipEntity[communityId=%s, userId=%s, role=%s, status=%s]"
                .formatted(communityId, userId, communityRole, status);
    }

    /** Composite key. Matches {@code communities_membership_pkey (community_id, user_id)}. */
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
