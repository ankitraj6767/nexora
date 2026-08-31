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
 * A co-host.
 *
 * <p>A co-host can do everything the host can except transfer or delete: edit, cancel, invite, and read the
 * attendee list. There is no role column because there is one kind of co-host — a second tier would be a role
 * model, and an event is not a page.
 */
@Entity
@Table(name = "events_cohost")
@IdClass(EventCohostEntity.Key.class)
public class EventCohostEntity {

    @Id
    @Column(name = "event_id", nullable = false, updatable = false)
    private UUID eventId;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected EventCohostEntity() {
        // JPA
    }

    public static EventCohostEntity of(UUID eventId, UUID userId, Instant now) {
        EventCohostEntity cohost = new EventCohostEntity();
        cohost.eventId = eventId;
        cohost.userId = userId;
        cohost.createdAt = now;
        return cohost;
    }

    public UUID getEventId() {
        return eventId;
    }

    public UUID getUserId() {
        return userId;
    }

    public Instant getCreatedAt() {
        return createdAt;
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
