package com.nexora.events.api;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may ask about an event.
 *
 * <p>One caller today: {@code recommendations} suggests upcoming public events. It needs the id, the host, the
 * start time and the going count, and none of the title, description, venue or roster.
 *
 * <p>Nothing outside {@code events} queries {@code events_*} ({@code MODULE_BOUNDARIES.md} rule 1).
 */
public interface EventAccess {

    /** An event's bare facts. Empty when absent or cancelled. */
    Optional<Summary> summary(UUID eventId);

    /** Batch form. Ids that do not resolve are absent from the map. */
    Map<UUID, Summary> summaries(Collection<UUID> eventIds);

    /**
     * Upcoming public events, as a recommendation candidate set.
     *
     * <p>Ungated deliberately, and safely, for the same reason {@code PostAccess.searchSnapshot} is: the caller is
     * a candidate generator rather than a viewer, and nothing reaches a person from this list until the caller has
     * run the real gate. Restricted to {@code PUBLIC} even so — a followers-only event has by definition not been
     * offered to strangers, and a recommendation goes to somebody with no relationship to the host.
     *
     * @param excludeHostIds hosts to leave out — blocks the caller has already resolved
     */
    java.util.List<Candidate> upcomingPublicCandidates(java.time.Instant from,
                                                       Collection<UUID> excludeHostIds,
                                                       int limit);

    /** @param visibility and {@code state} as names, so this port does not export the enums */
    record Summary(
            UUID eventId,
            UUID hostId,
            UUID communityId,
            String visibility,
            String state,
            java.time.Instant startsAt,
            int goingCount
    ) {
    }

    record Candidate(UUID eventId, UUID hostId, java.time.Instant startsAt, int goingCount) {
    }
}
