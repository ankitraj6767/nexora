package com.nexora.events.domain;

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
 * That somebody was invited to an event.
 *
 * <h2>An invitation has no state, and an RSVP is not stored here</h2>
 * There is deliberately no {@code accepted} column. An invitation is an offer; the answer lives in
 * {@code events_attendee}, and keeping them apart is what lets a person say they are going to a public event they
 * were never invited to, and lets an invitee ignore an invitation without that being recorded as a decline.
 *
 * <p>For a {@code PRIVATE} event this table is also the audience — the custom-member list the visibility
 * evaluator consults. That double duty is why the row is never deleted on RSVP: removing it would revoke the
 * person's access to the event they just said they were attending.
 */
@Entity
@Table(name = "events_invite")
@IdClass(EventInviteEntity.Key.class)
public class EventInviteEntity {

    @Id
    @Column(name = "event_id", nullable = false, updatable = false)
    private UUID eventId;

    @Id
    @Column(name = "invitee_id", nullable = false, updatable = false)
    private UUID inviteeId;

    @Column(name = "inviter_id", nullable = false, updatable = false)
    private UUID inviterId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected EventInviteEntity() {
        // JPA
    }

    public static EventInviteEntity of(UUID eventId, UUID inviteeId, UUID inviterId, Instant now) {
        EventInviteEntity invite = new EventInviteEntity();
        invite.eventId = eventId;
        invite.inviteeId = inviteeId;
        invite.inviterId = inviterId;
        invite.createdAt = now;
        return invite;
    }

    public UUID getEventId() {
        return eventId;
    }

    public UUID getInviteeId() {
        return inviteeId;
    }

    public UUID getInviterId() {
        return inviterId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID eventId;
        private UUID inviteeId;

        public Key() {
        }

        public Key(UUID eventId, UUID inviteeId) {
            this.eventId = eventId;
            this.inviteeId = inviteeId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(eventId, key.eventId) && Objects.equals(inviteeId, key.inviteeId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(eventId, inviteeId);
        }
    }
}
