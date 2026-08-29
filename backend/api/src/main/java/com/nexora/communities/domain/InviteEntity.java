package com.nexora.communities.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * An invitation to join a community.
 *
 * <h2>One invite per person per community, enforced by the database</h2>
 * {@code communities_invite_unique} is on {@code (community_id, invitee_id)} — not on
 * {@code (community_id, inviter_id, invitee_id)}. That is deliberate and is the anti-nag rule: if the
 * constraint included the inviter, every member of a community could independently invite the same person, and
 * a 200-member community could deliver 200 invitations to one account that had already declined. With this
 * shape, a declined invitation blocks further invitations to that person for that community from anybody.
 *
 * <p>The cost is that a member cannot invite somebody another member already invited. That is the correct
 * trade: the invitation already exists, and a second one adds nothing the first did not.
 *
 * <h2>A decline is permanent for this community</h2>
 * The row moves to {@code DECLINED} and stays. Deleting it would restore the ability to re-invite, which makes
 * the decline decorative. Somebody who declines and later changes their mind joins or requests to join
 * directly — the invitation was a convenience, not the only door.
 */
@Entity
@Table(name = "communities_invite")
public class InviteEntity {

    public enum State {
        PENDING, ACCEPTED, DECLINED, EXPIRED
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "community_id", nullable = false, updatable = false)
    private UUID communityId;

    @Column(name = "inviter_id", nullable = false)
    private UUID inviterId;

    @Column(name = "invitee_id", nullable = false, updatable = false)
    private UUID inviteeId;

    @Column(name = "state", nullable = false, length = 16)
    private String state = State.PENDING.name();

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "decided_at")
    private Instant decidedAt;

    protected InviteEntity() {
        // JPA
    }

    private InviteEntity(UUID id, UUID communityId, UUID inviterId, UUID inviteeId, Instant createdAt) {
        this.id = id;
        this.communityId = communityId;
        this.inviterId = inviterId;
        this.inviteeId = inviteeId;
        this.createdAt = createdAt;
    }

    public static InviteEntity pending(UUID id, UUID communityId, UUID inviterId, UUID inviteeId,
                                       Instant now) {
        return new InviteEntity(id, communityId, inviterId, inviteeId, now);
    }

    // ------------------------------------------------------------------ transitions

    public void accept(Instant now) {
        this.state = State.ACCEPTED.name();
        this.decidedAt = now;
    }

    public void decline(Instant now) {
        this.state = State.DECLINED.name();
        this.decidedAt = now;
    }

    /**
     * Re-issues a lapsed invitation.
     *
     * <p>Legal only from {@code EXPIRED} — the service enforces that. Reviving a {@code DECLINED} row through
     * this method would defeat the permanence of a decline, so the one caller checks the state first and the
     * check is not repeated here; putting it in both places means it can disagree with itself.
     */
    public void reissue(UUID newInviterId, Instant now) {
        this.state = State.PENDING.name();
        this.inviterId = newInviterId;
        this.decidedAt = null;
        this.createdAt = now;
    }

    /** Ages out an invitation nobody answered. Run by maintenance, not by a read. */
    public void expire(Instant now) {
        this.state = State.EXPIRED.name();
        this.decidedAt = now;
    }

    // ------------------------------------------------------------------ queries

    public boolean isPending() {
        return State.PENDING.name().equals(state);
    }

    public boolean isDeclined() {
        return State.DECLINED.name().equals(state);
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getInviterId() {
        return inviterId;
    }

    public UUID getInviteeId() {
        return inviteeId;
    }

    public State getState() {
        return State.valueOf(state);
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDecidedAt() {
        return decidedAt;
    }

    @Override
    public String toString() {
        return "InviteEntity[id=%s, communityId=%s, inviteeId=%s, state=%s]"
                .formatted(id, communityId, inviteeId, state);
    }
}
