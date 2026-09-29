package com.nexora.events.domain;

import com.nexora.events.api.EventDiscussionAccess;
import com.nexora.events.api.EventDiscussionStanding;
import com.nexora.events.infrastructure.EventAttendeeRepository;
import com.nexora.events.infrastructure.EventInviteRepository;
import com.nexora.events.infrastructure.EventRepository;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Implements {@link EventDiscussionAccess} over {@link EventGate}.
 *
 * <p>Reading is exactly "may see the event": {@link EventGate#canView} is the single visibility rule for an event
 * (audience, invite list, community container, blocks with the host), and the thread inherits it rather than
 * restating it. The rule for writing is on {@link EventDiscussionStanding}.
 *
 * <p>Its own class rather than more methods on {@code EventService}, which already implements the ungated
 * {@code EventAccess}: keeping the gated port in a separate bean keeps the two from being confused at a call site.
 */
@Component
public class EventDiscussionGate implements EventDiscussionAccess {

    private final EventRepository events;
    private final EventGate gate;
    private final EventInviteRepository invites;
    private final EventAttendeeRepository attendees;

    public EventDiscussionGate(EventRepository events,
                               EventGate gate,
                               EventInviteRepository invites,
                               EventAttendeeRepository attendees) {
        this.events = events;
        this.gate = gate;
        this.invites = invites;
        this.attendees = attendees;
    }

    @Override
    @Transactional(readOnly = true)
    public EventDiscussionStanding standing(UUID eventId, NexoraPrincipal viewer) {
        if (eventId == null) {
            return EventDiscussionStanding.HIDDEN;
        }
        Optional<EventEntity> found = events.findAnyById(eventId);
        if (found.isEmpty()) {
            return EventDiscussionStanding.HIDDEN;
        }
        EventEntity event = found.get();
        if (!gate.canView(viewer, event)) {
            return EventDiscussionStanding.HIDDEN;
        }
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        return decide(viewerId,
                viewerId != null && gate.canManage(viewerId, event),
                event.isCancelled(),
                viewerId != null && invites.isInvited(eventId, viewerId),
                viewerId == null ? null : attendees.find(eventId, viewerId)
                        .map(EventAttendeeEntity::getStatus)
                        .orElse(null));
    }

    /**
     * The write rule, given a viewer who can already see the event. Static so the rule is tested without a
     * database.
     */
    static EventDiscussionStanding decide(UUID viewerId, boolean manages, boolean cancelled, boolean invited,
                                          com.nexora.events.api.RsvpStatus rsvp) {
        if (viewerId == null) {
            return EventDiscussionStanding.READ;
        }
        if (manages) {
            return EventDiscussionStanding.MANAGE;
        }
        if (cancelled) {
            return EventDiscussionStanding.READ;
        }
        boolean stake = invited || (rsvp != null && rsvp.wantsReminders());
        return stake ? EventDiscussionStanding.POST : EventDiscussionStanding.READ;
    }
}
