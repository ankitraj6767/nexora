package com.nexora.events.domain;

import com.nexora.events.api.EventAttendeeView;
import com.nexora.events.api.EventState;
import com.nexora.events.api.EventView;
import com.nexora.events.api.RsvpStatus;
import com.nexora.events.infrastructure.EventAttendeeRepository;
import com.nexora.events.infrastructure.EventAttendanceReadRow;
import com.nexora.events.infrastructure.EventCohostRepository;
import com.nexora.events.infrastructure.EventInviteRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.profiles.api.ProfileSummary;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Builds event projections.
 *
 * <h2>The join link is the field this class exists to get right</h2>
 * {@code online_url} is disclosed only to a manager or to somebody whose RSVP is {@code GOING}. A public online
 * event that ships its join link in the payload is an event anybody can crash, and that is the single most common
 * failure of online-event features — the link is treated as metadata when it is in fact the door.
 *
 * <p>Deciding it here rather than in a controller means every surface gets the same answer. A projector that
 * returned the link and left the filtering to its callers would eventually be reused on a list.
 */
@Component
public class EventProjector {

    /** Co-hosts rendered per event. A larger list is not a co-host list, it is a mistake. */
    private static final Limit COHOST_CEILING = Limit.of(20);

    private final EventCohostRepository cohosts;
    private final EventAttendeeRepository attendees;
    private final EventInviteRepository invites;
    private final ProfileSummaries profiles;

    public EventProjector(EventCohostRepository cohosts,
                          EventAttendeeRepository attendees,
                          EventInviteRepository invites,
                          ProfileSummaries profiles) {
        this.cohosts = cohosts;
        this.attendees = attendees;
        this.invites = invites;
        this.profiles = profiles;
    }

    /** One event. Written in terms of {@link #projectAll} so the two cannot answer differently. */
    @Transactional(readOnly = true)
    public EventView project(NexoraPrincipal viewer, EventEntity event, Instant now) {
        List<EventView> projected = projectAll(viewer, List.of(event), now);
        return projected.isEmpty() ? null : projected.getFirst();
    }

    /**
     * A page of events for one viewer, in a fixed number of queries.
     *
     * <p>Five loads regardless of page size: co-hosts, current counts with the viewer's own RSVP, the viewer's invitations, host
     * summaries, and nothing else. Every input appears in the output — filtering happens in
     * {@link EventGate#visible} before this is reached.
     */
    @Transactional(readOnly = true)
    public List<EventView> projectAll(NexoraPrincipal viewer, List<EventEntity> events, Instant now) {
        if (events.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        List<UUID> eventIds = events.stream().map(EventEntity::getId).toList();

        Map<UUID, List<UUID>> cohostsByEvent = new LinkedHashMap<>();
        cohosts.findForEvents(eventIds).forEach(row -> cohostsByEvent
                .computeIfAbsent(row.getEventId(), key -> new ArrayList<>())
                .add(row.getUserId()));

        // A concurrent answer may commit after the candidate EventEntity was loaded.
        // The counters and the answer must come from the same statement.
        Map<UUID, EventAttendanceReadRow> attendance = new LinkedHashMap<>();
        attendees.readAttendanceSnapshots(viewerId, eventIds)
                .forEach(row -> attendance.put(row.eventId(), row));
        Set<UUID> myInvites = new HashSet<>();
        if (viewerId != null) {
            myInvites.addAll(invites.findInvitedAmong(viewerId, eventIds));
        }

        Set<UUID> hostIds = new LinkedHashSet<>();
        events.forEach(event -> hostIds.add(event.getHostId()));
        Map<UUID, ProfileSummary> hosts = profiles.summariesOf(viewer, hostIds);

        List<EventView> out = new ArrayList<>(events.size());
        for (EventEntity event : events) {
            List<UUID> eventCohosts = cohostsByEvent.getOrDefault(event.getId(), List.of());
            boolean manages = viewerId != null
                    && (viewerId.equals(event.getHostId()) || eventCohosts.contains(viewerId));
            EventAttendanceReadRow current = attendance.get(event.getId());
            if (current == null) {
                // A concurrent erasure can remove the event between the candidate read
                // and the scalar snapshot. Do not render stale or invented attendance.
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
            RsvpStatus rsvp = current.status() == null ? null : RsvpStatus.valueOf(current.status());
            ProfileSummary host = hosts.get(event.getHostId());

            // The join link: managers, and people who said they are going. Not "interested" — an interested
            // person has not committed, and the whole point of the restriction is that a link handed to everybody
            // who clicked a button is a link handed to everybody.
            boolean mayJoin = manages || rsvp == RsvpStatus.GOING;
            // The completion worker persists this fact asynchronously. A read can already
            // report it without mutating the row or replacing a cancellation.
            EventState state = event.getState() == EventState.SCHEDULED && event.hasFinished(now)
                    ? EventState.COMPLETED : event.getState();

            out.add(new EventView(
                    event.getId(),
                    event.getHostId(),
                    host == null ? null : host.handle(),
                    host == null ? null : host.displayName(),
                    host == null ? null : host.avatarMediaId(),
                    event.getCommunityId(),
                    event.getPageId(),
                    event.getTitle(),
                    event.getDescription(),
                    event.getVisibility(),
                    event.getCoverMediaId(),
                    event.getStartsAt(),
                    event.getEndsAt(),
                    event.getTimezone(),
                    event.isOnline(),
                    // Legacy non-web or malformed values are not navigation targets. A manager may
                    // replace them through the ordinary relocate action; no stored value is rewritten.
                    mayJoin && event.isOnline() && EventEntity.isSafeOnlineUrl(event.getOnlineUrl())
                            ? event.getOnlineUrl().trim() : null,
                    event.getLocationName(),
                    event.getLocationLat(),
                    event.getLocationLon(),
                    current.goingCount(),
                    current.interestedCount(),
                    state,
                    event.getCancelReason(),
                    eventCohosts.size() > COHOST_CEILING.max()
                            ? eventCohosts.subList(0, COHOST_CEILING.max())
                            : eventCohosts,
                    rsvp,
                    myInvites.contains(event.getId()),
                    manages,
                    event.getCreatedAt()));
        }
        return List.copyOf(out);
    }

    /**
     * The attendee roster. Host and co-hosts only, enforced at the service layer.
     *
     * <p>Attendees whose account no longer resolves are omitted, so the roster can be shorter than the counts. That
     * is honest: the count is a count of answers and the roster is a list of people, and an erased account
     * answered without still being somebody to name.
     */
    @Transactional(readOnly = true)
    public List<EventAttendeeView> projectRoster(NexoraPrincipal viewer, UUID eventId,
                                                 List<EventAttendeeEntity> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Set<UUID> userIds = new LinkedHashSet<>();
        rows.forEach(row -> userIds.add(row.getUserId()));
        Map<UUID, ProfileSummary> summaries = profiles.summariesOf(viewer, userIds);
        if (summaries.isEmpty()) {
            return List.of();
        }
        // An event may have more than 1,000 invites. Intersect with the visible roster page rather than
        // reading a capped event-wide list that can omit a real invitation and mark the attendee uninvited.
        Set<UUID> invited = new HashSet<>(invites.findInviteeIdsAmong(eventId, summaries.keySet()));

        List<EventAttendeeView> out = new ArrayList<>(rows.size());
        for (EventAttendeeEntity row : rows) {
            ProfileSummary summary = summaries.get(row.getUserId());
            if (summary == null) {
                continue;
            }
            out.add(new EventAttendeeView(row.getUserId(), summary.handle(), summary.displayName(),
                    summary.avatarMediaId(), row.getStatus(), invited.contains(row.getUserId()),
                    row.getUpdatedAt()));
        }
        return List.copyOf(out);
    }
}
