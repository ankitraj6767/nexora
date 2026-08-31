package com.nexora.events.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * An event as one particular viewer may see it.
 *
 * <h2>Location precision is capped in the schema, not here</h2>
 * {@code events_event.location_lat/lon} are {@code numeric(8,3)} — about 110 m — so an event cannot reveal a
 * precise home address even if a client sent one. The rounding happens at write time; this record just carries what
 * was stored. Stated because a reader of this file will otherwise wonder where the truncation is.
 *
 * @param onlineUrl   the join link. Non-null only for a viewer whose RSVP is {@code GOING} or who hosts the
 *                    event — a public online event whose link is in its own payload is an event anybody can
 *                    crash, which is the single most common failure of online-event features
 * @param viewerRsvp  the caller's own answer, or null when they have not answered
 * @param viewerInvited whether the caller holds an invitation. Their own fact
 * @param canManage   whether the caller may edit, cancel, invite or read the attendee list. True for the host and
 *                    for co-hosts, computed here so a client never has to compare ids
 * @param goingCount  denormalised. Shown to everybody who can see the event, because a count is what makes an
 *                    event legible — unlike the roster, which is host-only
 */
public record EventView(
        UUID id,
        UUID hostId,
        String hostHandle,
        String hostDisplayName,
        UUID hostAvatarMediaId,
        UUID communityId,
        UUID pageId,
        String title,
        String description,
        EventVisibility visibility,
        UUID coverMediaId,
        Instant startsAt,
        Instant endsAt,
        String timezone,
        boolean online,
        String onlineUrl,
        String locationName,
        Double locationLat,
        Double locationLon,
        int goingCount,
        int interestedCount,
        EventState state,
        String cancelReason,
        List<UUID> cohostIds,
        RsvpStatus viewerRsvp,
        boolean viewerInvited,
        boolean canManage,
        Instant createdAt
) {

    public EventView {
        cohostIds = cohostIds == null ? List.of() : List.copyOf(cohostIds);
    }

    /** Whether the event has not happened yet, for a client deciding between "starts" and "started". */
    public boolean isUpcoming(Instant now) {
        return state == EventState.SCHEDULED && startsAt.isAfter(now);
    }

    /** Never prints the title, the description or the join link. */
    @Override
    public String toString() {
        return "EventView[id=%s, host=%s, visibility=%s, state=%s, startsAt=%s]"
                .formatted(id, hostId, visibility, state, startsAt);
    }
}
