package com.nexora.events.domain;

import com.nexora.events.api.RsvpStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/** One person's answer to one event. */
@Entity
@Table(name = "events_attendee")
@IdClass(EventAttendeeEntity.Key.class)
public class EventAttendeeEntity {

    @Id
    @Column(name = "event_id", nullable = false, updatable = false)
    private UUID eventId;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "status", nullable = false, length = 16)
    private String status;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected EventAttendeeEntity() {
        // JPA
    }

    public static EventAttendeeEntity of(UUID eventId, UUID userId, RsvpStatus status, Instant now) {
        EventAttendeeEntity attendee = new EventAttendeeEntity();
        attendee.eventId = eventId;
        attendee.userId = userId;
        attendee.status = status.name();
        attendee.createdAt = now;
        attendee.updatedAt = now;
        return attendee;
    }

    /**
     * Changes the answer.
     *
     * <p>{@code created_at} deliberately does not move: it records when this person first engaged with the event,
     * which is what a host's "responded" column means, and resetting it on every change would make somebody who
     * switched from interested to going look like a last-minute arrival.
     */
    public void respond(RsvpStatus status, Instant now) {
        this.status = status.name();
        this.updatedAt = now;
    }

    public UUID getEventId() {
        return eventId;
    }

    public UUID getUserId() {
        return userId;
    }

    public RsvpStatus getStatus() {
        return RsvpStatus.valueOf(status);
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID eventId;
        private UUID userId;

        public Key() {
        }

        public Key(UUID eventId, UUID userId) {
            this.eventId = eventId;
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
            return Objects.equals(eventId, key.eventId) && Objects.equals(userId, key.userId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(eventId, userId);
        }
    }
}
