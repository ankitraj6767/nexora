package com.nexora.events.api;

import java.time.Instant;
import java.util.UUID;

/**
 * One attendee, shown only to the event's host and co-hosts.
 *
 * <h2>Why the roster is host-only even for a public event</h2>
 * Attendance is a statement about somebody's whereabouts at a particular time. A public event's <em>counts</em> are
 * a property of the event; its <em>roster</em> is a list of people's plans. The permission is
 * {@code events:attendee:read:host} rather than {@code events:attendee:read} for exactly this reason, and there is
 * deliberately no {@code :any} counterpart for staff.
 *
 * <p>What a non-host sees instead is the count, plus — on the event screen — the people they already know who are
 * going, which is resolved from their own friend list rather than from the roster.
 */
public record EventAttendeeView(
        UUID userId,
        String handle,
        String displayName,
        UUID avatarMediaId,
        RsvpStatus status,
        boolean invited,
        Instant respondedAt
) {
}
