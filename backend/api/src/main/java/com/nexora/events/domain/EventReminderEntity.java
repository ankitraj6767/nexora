package com.nexora.events.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A scheduled reminder for one person about one event.
 *
 * <h2>{@code due_at} is stored, not derived</h2>
 * The alternative — compute {@code starts_at - lead_minutes} in the query — cannot use an index and cannot be
 * partial on "not yet sent", so every pass of the reminder worker would scan every future reminder. The stored
 * column plus {@code events_reminder_due_idx} makes a pass an index scan over exactly the rows that are due.
 *
 * <p>The cost is that rescheduling an event has to rewrite the reminders. That is done in the same transaction as
 * the reschedule, so a moved event cannot keep a reminder for its old time — which is the failure this shape most
 * invites and the one most likely to be noticed by a user.
 */
@Entity
@Table(name = "events_reminder")
public class EventReminderEntity {

    /**
     * The lead times a reminder may be set for.
     *
     * <p>A closed set rather than an arbitrary number, for two reasons. Each value is a notification somebody
     * receives, so an open field is a way to schedule an unbounded number of them; and the copy differs per lead
     * ("tomorrow", "in an hour", "starting now"), so a value with no copy is a notification with no sentence.
     */
    public static final List<Integer> ALLOWED_LEAD_MINUTES = List.of(0, 15, 60, 1_440);

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "event_id", nullable = false, updatable = false)
    private UUID eventId;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "lead_minutes", nullable = false, updatable = false)
    private int leadMinutes;

    @Column(name = "due_at", nullable = false)
    private Instant dueAt;

    @Column(name = "sent_at")
    private Instant sentAt;

    protected EventReminderEntity() {
        // JPA
    }

    public static EventReminderEntity of(UUID id, UUID eventId, UUID userId, int leadMinutes,
                                         Instant startsAt) {
        if (!ALLOWED_LEAD_MINUTES.contains(leadMinutes)) {
            throw new IllegalArgumentException("Unsupported reminder lead: " + leadMinutes);
        }
        EventReminderEntity reminder = new EventReminderEntity();
        reminder.id = id;
        reminder.eventId = eventId;
        reminder.userId = userId;
        reminder.leadMinutes = leadMinutes;
        reminder.dueAt = startsAt.minus(Duration.ofMinutes(leadMinutes));
        return reminder;
    }

    /**
     * Recomputes {@code due_at} after a reschedule, and clears {@code sent_at}.
     *
     * <p>Clearing is deliberate and is the whole reason this method exists rather than a plain setter: an event
     * moved from Tuesday to Friday needs its reminders to fire again, and a row that still says it was sent would
     * be silently skipped. The cost is that somebody who was reminded about the Tuesday date is reminded again
     * about the Friday one, which is correct.
     */
    public void rescheduleFor(Instant startsAt) {
        this.dueAt = startsAt.minus(Duration.ofMinutes(leadMinutes));
        this.sentAt = null;
    }

    /** Marks it delivered. Idempotent, because the worker is at-least-once. */
    public void markSent(Instant now) {
        if (sentAt == null) {
            sentAt = now;
        }
    }

    public boolean isSent() {
        return sentAt != null;
    }

    public UUID getId() {
        return id;
    }

    public UUID getEventId() {
        return eventId;
    }

    public UUID getUserId() {
        return userId;
    }

    public int getLeadMinutes() {
        return leadMinutes;
    }

    public Instant getDueAt() {
        return dueAt;
    }

    public Instant getSentAt() {
        return sentAt;
    }

    @Override
    public String toString() {
        return "EventReminderEntity[id=%s, event=%s, user=%s, lead=%dm, due=%s, sent=%s]"
                .formatted(id, eventId, userId, leadMinutes, dueAt, sentAt != null);
    }
}
