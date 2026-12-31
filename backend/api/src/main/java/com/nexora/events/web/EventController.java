package com.nexora.events.web;

import com.nexora.events.api.EventAttendeeView;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventVisibility;
import com.nexora.events.api.RsvpStatus;
import com.nexora.events.domain.EventEntity;
import com.nexora.events.domain.EventService;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Events: creating them, finding them, answering them, and hosting them.
 *
 * <h2>Reads are anonymous where the event is public, and no lower</h2>
 * A shared link to a public event has to open without an account. The gate runs identically for an anonymous and
 * an authenticated caller: a {@code PRIVATE} event answers {@code 404} to both unless the caller is invited, and a
 * {@code COMMUNITY} event answers to the community's own rule.
 *
 * <p>The attendee roster is not anonymous and is not public. It is host-only, because attendance is a statement
 * about somebody's whereabouts at a particular time — see {@code EventAttendeeView}.
 */
@RestController
@RequestMapping("/api/v1")
public class EventController {

    private final EventService events;

    public EventController(EventService events) {
        this.events = events;
    }

    // ------------------------------------------------------------------ discovery

    /**
     * Upcoming public events, soonest first.
     *
     * <p>Ascending order, unlike every other list in the product: what a reader wants from an events list is what
     * is happening next, and a recency ordering would put an event created this morning for December above one
     * starting tonight.
     */
    @GetMapping("/events")
    @PermitAnonymous(reason = "Event discovery over public, scheduled events. PRIVATE and COMMUNITY events are "
            + "excluded by the query itself, and the host's own audience gate runs per caller — so an "
            + "anonymous reader sees the same set with no RSVP context and no join links.",
            enrichedWhenAuthenticated = true)
    public Page<EventView> discover(@RequestParam(name = "limit", required = false) Integer limit,
                                    @RequestParam(name = "cursor", required = false) String cursor) {
        return events.discover(CurrentPrincipal.get(), limit, cursor);
    }

    /** Upcoming public events by inclusive UTC start-date range. */
    @GetMapping("/events/by-date")
    @PermitAnonymous(reason = "Same public upcoming discovery and per-viewer event gate, restricted by UTC dates.",
            enrichedWhenAuthenticated = true)
    public Page<EventView> discoverEventsByDate(@RequestParam("from") String from,
                                                @RequestParam("through") String through,
                                                @RequestParam(name = "limit", required = false) Integer limit,
                                                @RequestParam(name = "cursor", required = false) String cursor) {
        return events.discoverByDate(CurrentPrincipal.get(), from, through, limit, cursor);
    }

    /**
     * Event search by title, location and description. {@code upcoming} defaults to true (scheduled and not yet
     * ended, soonest first); {@code upcoming=false} includes past events, most recent first.
     */
    @GetMapping("/events/search")
    @PermitAnonymous(reason = "Search over the events a caller may see. Every candidate passes EventGate — the "
            + "host's audience, blocks, the community read rule and the invite list — so an anonymous reader "
            + "finds only public events and nobody finds a community or invite-only event they are not entitled "
            + "to. Consumes the shared search budget, so it is not a cheaper way to enumerate.",
            enrichedWhenAuthenticated = true)
    public Page<EventView> search(@RequestParam("q") String query,
                                  @RequestParam(name = "upcoming", required = false) Boolean upcoming,
                                  @RequestParam(name = "limit", required = false) Integer limit,
                                  @RequestParam(name = "cursor", required = false) String cursor) {
        return events.search(CurrentPrincipal.get(), query, upcoming, limit, cursor);
    }

    /** Events the caller hosts or has answered. */
    @GetMapping("/events/mine")
    @RequiresPermission(Permission.EVENTS_EVENT_READ)
    public Page<EventView> mine(@RequestParam(name = "limit", required = false) Integer limit,
                                @RequestParam(name = "cursor", required = false) String cursor) {
        return events.mine(CurrentPrincipal.require(), limit, cursor);
    }

    /** Invitations the caller has received. */
    @GetMapping("/events/invitations")
    @RequiresPermission(Permission.EVENTS_EVENT_READ)
    public Page<EventView> invitations(@RequestParam(name = "limit", required = false) Integer limit,
                                       @RequestParam(name = "cursor", required = false) String cursor) {
        return events.invitations(CurrentPrincipal.require(), limit, cursor);
    }

    /** Upcoming events in a community. Gated by the community's own read rule. */
    @GetMapping("/communities/{communityId}/events")
    @PermitAnonymous(reason = "A public community's events are readable without an account, the same way its "
            + "announcements are. A PRIVATE community returns 404 before any event is reached.",
            enrichedWhenAuthenticated = true)
    public List<EventView> inCommunity(@PathVariable UUID communityId) {
        return events.inCommunity(CurrentPrincipal.get(), communityId);
    }

    // ------------------------------------------------------------------ one event

    @GetMapping("/events/{eventId}")
    @PermitAnonymous(reason = "A shared link to a public event must open without an account. A PRIVATE event "
            + "returns 404, indistinguishable from one that does not exist — and the join link is withheld "
            + "from everybody who has not said they are going.",
            enrichedWhenAuthenticated = true)
    public EventView get(@PathVariable UUID eventId) {
        return events.get(CurrentPrincipal.get(), eventId);
    }

    @PostMapping("/events")
    @RequiresPermission(Permission.EVENTS_EVENT_CREATE)
    @ResponseStatus(HttpStatus.CREATED)
    public EventView create(@Valid @RequestBody CreateEventRequest request) {
        return events.create(CurrentPrincipal.require(), new EventService.CreateCommand(
                request.title(), request.description(), request.visibility(), request.communityId(),
                request.coverMediaId(), request.startsAt(), request.endsAt(), request.timezone(),
                Boolean.TRUE.equals(request.online()), request.onlineUrl(), request.locationName(),
                request.locationLat(), request.locationLon()));
    }

    /**
     * Changes an event. Host or co-host.
     *
     * <p>Null means "leave it". {@code relocate} is an explicit flag rather than inferred from nulls, because
     * "clear the venue" and "leave the venue alone" are both expressed with nulls and they are different
     * instructions.
     */
    @PatchMapping("/events/{eventId}")
    @RequiresPermission(Permission.EVENTS_EVENT_UPDATE_HOST)
    public EventView update(@PathVariable UUID eventId,
                            @Valid @RequestBody UpdateEventRequest request) {
        return events.update(CurrentPrincipal.require(), eventId, new EventService.UpdateCommand(
                request.title(), request.description(), request.visibility(), request.coverMediaId(),
                request.startsAt(), request.endsAt(), request.timezone(),
                Boolean.TRUE.equals(request.relocate()), Boolean.TRUE.equals(request.online()),
                request.onlineUrl(), request.locationName(), request.locationLat(),
                request.locationLon()));
    }

    /**
     * Cancels an event. Host or co-host.
     *
     * <p>A {@code POST} rather than a {@code DELETE}, because cancelling is not deleting: the event stays readable
     * with its reason so the people who said they were going find out. There is deliberately no delete route for an
     * event with attendees.
     */
    @PostMapping("/events/{eventId}/cancel")
    @RequiresPermission(Permission.EVENTS_EVENT_CANCEL_HOST)
    public EventView cancel(@PathVariable UUID eventId,
                            @Valid @RequestBody CancelRequest request) {
        return events.cancel(CurrentPrincipal.require(), eventId, request.reason());
    }

    // ------------------------------------------------------------------ rsvp

    /** Records or changes the caller's answer. Idempotent. */
    @PostMapping("/events/{eventId}/rsvp")
    @RequiresPermission(Permission.EVENTS_RSVP_WRITE)
    public EventView rsvp(@PathVariable UUID eventId, @Valid @RequestBody RsvpRequest request) {
        return events.rsvp(CurrentPrincipal.require(), eventId, request.status());
    }

    /**
     * The attendee roster. Host and co-hosts only.
     *
     * <p>{@code 404} to a non-manager who can see the event, deliberately: the roster is not a resource whose
     * existence is worth confirming, and a {@code 403} would tell a viewer there is a list of people to be seen.
     */
    @GetMapping("/events/{eventId}/attendees")
    @RequiresPermission(Permission.EVENTS_ATTENDEE_READ_HOST)
    public Page<EventAttendeeView> attendees(
            @PathVariable UUID eventId,
            @RequestParam(name = "status", required = false) RsvpStatus status,
            @RequestParam(name = "limit", required = false) Integer limit,
            @RequestParam(name = "cursor", required = false) String cursor) {
        return events.roster(CurrentPrincipal.require(), eventId, status, limit, cursor);
    }

    // ------------------------------------------------------------------ invitations

    /**
     * Invites people. Host or co-host.
     *
     * <p>Returns the invitees actually invited, which may be fewer than requested: somebody whose privacy settings
     * refuse an invitation from this host is skipped rather than failing the batch, and the caller is told by the
     * shorter list rather than by an error.
     */
    @PostMapping("/events/{eventId}/invites")
    @RequiresPermission(Permission.EVENTS_INVITE_WRITE_HOST)
    public InviteReceipt invite(@PathVariable UUID eventId,
                                @Valid @RequestBody InviteRequest request) {
        List<UUID> invited = events.invite(CurrentPrincipal.require(), eventId, request.inviteeIds());
        return new InviteReceipt(invited,
                request.inviteeIds() == null ? 0 : request.inviteeIds().size() - invited.size());
    }

    // ------------------------------------------------------------------ co-hosts

    @PostMapping("/events/{eventId}/cohosts")
    @RequiresPermission(Permission.EVENTS_COHOST_ASSIGN_HOST)
    public EventView addCohost(@PathVariable UUID eventId,
                               @Valid @RequestBody CohostRequest request) {
        return events.addCohost(CurrentPrincipal.require(), eventId, request.userId());
    }

    @DeleteMapping("/events/{eventId}/cohosts/{userId}")
    @RequiresPermission(Permission.EVENTS_COHOST_ASSIGN_HOST)
    public EventView removeCohost(@PathVariable UUID eventId, @PathVariable UUID userId) {
        return events.removeCohost(CurrentPrincipal.require(), eventId, userId);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * @param visibility defaults to {@code PUBLIC}
     * @param timezone   the zone "7pm" was meant in. Every client sends its device zone; UTC is the fallback
     * @param locationLat rounded server-side to three decimal places, about 110 m. An event must never publish a
     *                    precise home address
     */
    public record CreateEventRequest(
            @NotBlank @Size(max = EventEntity.TITLE_MAX) String title,
            @Size(max = EventEntity.DESCRIPTION_MAX) String description,
            EventVisibility visibility,
            UUID communityId,
            UUID coverMediaId,
            @NotNull Instant startsAt,
            Instant endsAt,
            @Size(max = 64) String timezone,
            Boolean online,
            @Size(max = 500) String onlineUrl,
            @Size(max = EventEntity.LOCATION_NAME_MAX) String locationName,
            Double locationLat,
            Double locationLon
    ) {
    }

    /** Null means "leave it alone". {@code relocate} opts the venue fields in. */
    public record UpdateEventRequest(
            @Size(min = 1, max = EventEntity.TITLE_MAX) String title,
            @Size(max = EventEntity.DESCRIPTION_MAX) String description,
            EventVisibility visibility,
            UUID coverMediaId,
            Instant startsAt,
            Instant endsAt,
            @Size(max = 64) String timezone,
            Boolean relocate,
            Boolean online,
            @Size(max = 500) String onlineUrl,
            @Size(max = EventEntity.LOCATION_NAME_MAX) String locationName,
            Double locationLat,
            Double locationLon
    ) {
    }

    public record CancelRequest(@NotBlank @Size(max = 500) String reason) {
    }

    public record RsvpRequest(@NotNull RsvpStatus status) {
    }

    public record InviteRequest(
            @NotNull @Size(min = 1, max = EventService.MAX_INVITEES_PER_CALL) List<UUID> inviteeIds
    ) {
    }

    /** @param skipped how many were not invited, because their settings refuse invitations from this host */
    public record InviteReceipt(List<UUID> invited, int skipped) {
    }

    public record CohostRequest(@NotNull UUID userId) {
    }
}
