package com.nexora.events.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.UUID;

/**
 * Who may read, write in and tidy an event's discussion thread.
 *
 * <p>The discussion itself is owned by {@code posts} — a discussion entry is an ordinary post carrying an
 * {@code event_id} (V1062), so it gets comments, reactions, reporting and moderation from the machinery every post
 * already has. What {@code posts} cannot answer is the event-shaped half of the question: whether this viewer may
 * see the event at all, and what their relationship to it is. That lives here, next to {@code EventGate}, so the
 * event's visibility rule is decided in one place.
 *
 * <p>A separate port rather than more methods on {@link EventAccess}, because {@code EventAccess} is an ungated
 * candidate/summary surface for {@code recommendations} and this one is viewer-gated. Mixing the two is how an
 * ungated method ends up being called where a gated one was meant.
 */
public interface EventDiscussionAccess {

    /**
     * This viewer's standing in the event's discussion.
     *
     * <p>{@link EventDiscussionStanding#HIDDEN} for an event that does not exist, and for one this viewer may not
     * see — the two are deliberately the same answer, exactly as they are on {@code GET /events/{id}}.
     *
     * @param viewer null or anonymous for a signed-out reader
     */
    EventDiscussionStanding standing(UUID eventId, NexoraPrincipal viewer);
}
