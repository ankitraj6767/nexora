package com.nexora.events.domain;

import com.nexora.events.api.EventHosts;
import com.nexora.events.infrastructure.EventCohostRepository;
import com.nexora.events.infrastructure.EventRepository;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Implements {@link EventHosts}: the host, then co-hosts, bounded by {@link EventService#MAX_COHOSTS}.
 *
 * <p>Its own bean rather than a method on {@code EventDiscussionGate} (the viewer-gated port) or
 * {@code EventService} (the ungated summary surface), so the three questions stay distinguishable at a call site.
 */
@Component
public class EventHostDirectory implements EventHosts {

    private final EventRepository events;
    private final EventCohostRepository cohosts;

    public EventHostDirectory(EventRepository events, EventCohostRepository cohosts) {
        this.events = events;
        this.cohosts = cohosts;
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> hostAndCohostIds(UUID eventId) {
        if (eventId == null) {
            return List.of();
        }
        return events.findAnyById(eventId)
                .map(event -> {
                    List<UUID> ids = new ArrayList<>();
                    ids.add(event.getHostId());
                    for (UUID cohost : cohosts.findCohostIds(eventId, Limit.of(EventService.MAX_COHOSTS))) {
                        if (!ids.contains(cohost)) {
                            ids.add(cohost);
                        }
                    }
                    return List.copyOf(ids);
                })
                .orElse(List.of());
    }
}
