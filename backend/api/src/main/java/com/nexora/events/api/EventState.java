package com.nexora.events.api;

/**
 * An event's lifecycle. Mirrors {@code events_event_state_valid}.
 *
 * <h2>{@code COMPLETED} is set by a worker, not by the host</h2>
 * An event that has finished is a fact about the clock rather than a decision, so asking the host to mark it
 * complete would leave every event they forgot about permanently "upcoming". {@code EventCompletionWorker} moves
 * them, and the read path treats a past {@code SCHEDULED} event as completed anyway — so a worker outage delays
 * a label rather than breaking a surface.
 *
 * <h2>Cancelling is not deleting</h2>
 * A cancelled event stays readable, keeps its attendee list and carries its reason. That is the point: the people
 * who said they were going need to find out, and an event that vanishes tells them nothing. Deletion is not
 * offered at all for an event with attendees.
 */
public enum EventState {

    SCHEDULED,

    /** Called off by its host. Readable, with a reason, so attendees learn why. */
    CANCELLED,

    /** Finished. Set by the completion worker. */
    COMPLETED;

    /** Whether RSVPs and invitations are still accepted. */
    public boolean acceptsAttendance() {
        return this == SCHEDULED;
    }

    /** Whether the event should appear on an upcoming-events surface. */
    public boolean isUpcoming() {
        return this == SCHEDULED;
    }
}
