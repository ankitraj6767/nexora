package com.nexora.events.api;

/**
 * An attendee's answer. Mirrors {@code events_attendee_status_valid}.
 *
 * <h2>{@code NOT_GOING} is stored rather than deleted, and that is the interesting one</h2>
 * The obvious model is two states plus absence: going, interested, or no row. Storing an explicit decline costs a
 * row and buys two things. A host can distinguish "twenty people have not answered" from "twenty people said no",
 * which is the difference between chasing invitations and cancelling the event. And a declined invitation stops
 * producing reminders — with no row, the reminder scheduler cannot tell a decline from an unanswered invite, so it
 * would keep nudging somebody who has already said no.
 */
public enum RsvpStatus {

    GOING,
    INTERESTED,

    /** An explicit decline. Suppresses reminders and is visible to the host as an answer. */
    NOT_GOING;

    /** Whether this answer counts towards the going total. */
    public boolean countsAsGoing() {
        return this == GOING;
    }

    /** Whether this answer counts towards the interested total. */
    public boolean countsAsInterested() {
        return this == INTERESTED;
    }

    /** Whether a reminder should be scheduled for somebody who answered this way. */
    public boolean wantsReminders() {
        return this == GOING || this == INTERESTED;
    }
}
