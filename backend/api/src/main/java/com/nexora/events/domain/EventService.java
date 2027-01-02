package com.nexora.events.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.events.api.EventAccess;
import com.nexora.events.api.EventAttendeeView;
import com.nexora.events.api.EventEvents;
import com.nexora.events.api.EventState;
import com.nexora.events.api.EventView;
import com.nexora.events.api.EventVisibility;
import com.nexora.events.api.RsvpStatus;
import com.nexora.events.infrastructure.EventAttendeeRepository;
import com.nexora.events.infrastructure.EventCohostRepository;
import com.nexora.events.infrastructure.EventInviteRepository;
import com.nexora.events.infrastructure.EventMutationStore;
import com.nexora.events.infrastructure.EventReminderRepository;
import com.nexora.events.infrastructure.EventRepository;
import com.nexora.media.api.MediaAccess;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Creating, reading, RSVPing to, inviting to and cancelling events.
 *
 * <h2>An RSVP schedules reminders, and withdrawing one removes them</h2>
 * The two are inseparable: a reminder for an event somebody is no longer attending is the most annoying
 * notification the product can send, and it is also the easiest to leave behind. So {@link #rsvp} writes the
 * reminders and {@link #rsvp} with {@code NOT_GOING} deletes them, in the same transaction as the answer.
 *
 * <h2>Rescheduling rewrites every reminder</h2>
 * {@code events_reminder.due_at} is stored rather than derived, which makes the worker's pass an index scan and
 * makes a reschedule a rewrite. Done in the same transaction as the reschedule, so a moved event cannot keep a
 * reminder pointing at its old time.
 */
@Service
public class EventService implements EventAccess {

    private static final Logger log = LoggerFactory.getLogger(EventService.class);

    /** How many events one account may create per day, on top of the rate limit. */
    public static final int MAX_PER_DAY = 20;

    /** Invitees per request. Beyond this it is a mailing list, not an invitation. */
    public static final int MAX_INVITEES_PER_CALL = 100;

    /** Co-hosts per event. */
    public static final int MAX_COHOSTS = 20;

    /** Discovery page ceiling. */
    private static final int DISCOVERY_PAGE_MAX = 50;

    /** Roster page ceiling. */
    private static final int ROSTER_PAGE_MAX = 100;

    /** Attendees told about a cancellation or a reschedule, inside one drain pass. */
    private static final int MAX_NOTIFY = 500;

    /** How far in the past an event may be created. Zero: an event in the past is a mistake or a backfill. */
    private static final Duration PAST_TOLERANCE = Duration.ofMinutes(5);

    /** How far ahead an event may be scheduled. Two years — beyond that it is an intention, not an event. */
    private static final Duration FUTURE_HORIZON = Duration.ofDays(730);

    private static final String ENDPOINT_DISCOVERY = "events.discover";
    private static final String ENDPOINT_DISCOVERY_DATE = "events.discover.date";
    private static final String ENDPOINT_MINE = "events.mine";
    private static final String ENDPOINT_ROSTER = "events.roster";
    private static final String ENDPOINT_INVITES = "events.invites";
    /** Limit privacy work on a list dominated by withheld candidates. */
    private static final int VISIBILITY_SCAN_BATCHES = 20;
    private static final int VISIBILITY_SCAN_MIN_BATCH = 50;

    private final EventRepository events;
    private final EventAttendeeRepository attendees;
    private final EventInviteRepository invites;
    private final EventCohostRepository cohosts;
    private final EventReminderRepository reminders;
    private final EventGate gate;
    private final EventProjector projector;
    private final CommunityAccess communities;
    private final PrivacyDecisionService privacy;
    private final MediaAccess media;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher domainEvents;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final java.time.Clock clock;
    private final EventMutationStore currentMutation;

    public EventService(EventRepository events,
                        EventAttendeeRepository attendees,
                        EventInviteRepository invites,
                        EventCohostRepository cohosts,
                        EventReminderRepository reminders,
                        EventGate gate,
                        EventProjector projector,
                        CommunityAccess communities,
                        PrivacyDecisionService privacy,
                        MediaAccess media,
                        RateLimiter rateLimiter,
                        DomainEventPublisher domainEvents,
                        SignedCursor cursors,
                        NexoraProperties properties,
                        java.time.Clock clock,
                        EventMutationStore currentMutation) {
        this.events = events;
        this.attendees = attendees;
        this.invites = invites;
        this.cohosts = cohosts;
        this.reminders = reminders;
        this.gate = gate;
        this.projector = projector;
        this.communities = communities;
        this.privacy = privacy;
        this.media = media;
        this.rateLimiter = rateLimiter;
        this.domainEvents = domainEvents;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.clock = clock;
        this.currentMutation = currentMutation;
    }

    // ------------------------------------------------------------------ create

    /**
     * Creates an event, with the host attending.
     *
     * <p>The host's own {@code GOING} row is written in the same transaction. That is not a formality: the going
     * count would otherwise start at zero for an event its own host is plainly attending, and the reminder
     * scheduling path keys off the attendee row — so a host with no row would get no reminder for their own event.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a bad time, title or visibility combination,
     *         {@code COMMUNITY_NOT_FOUND} when a community event names a community the host cannot post in,
     *         {@code CONFLICT} at {@link #MAX_PER_DAY}
     */
    @Transactional
    public EventView create(NexoraPrincipal actor, CreateCommand command) {
        UUID hostId = actor.userId();
        Instant now = clock.instant();

        EventVisibility visibility = command.visibility() == null
                ? EventVisibility.PUBLIC
                : command.visibility();

        validateTiming(command.startsAt(), command.endsAt(), now);
        if (command.online() && !EventEntity.isSafeOnlineUrl(command.onlineUrl())) {
            throw NexoraException.validation("onlineUrl", "INVALID", "Enter an absolute HTTP or HTTPS join link.");
        }
        if (command.title() == null || command.title().isBlank()) {
            throw NexoraException.validation("title", "REQUIRED", "Give the event a name.");
        }
        if (command.title().length() > EventEntity.TITLE_MAX) {
            throw NexoraException.validation("title", "TOO_LONG",
                    "A title is at most %d characters.".formatted(EventEntity.TITLE_MAX));
        }
        if (command.description() != null
                && command.description().length() > EventEntity.DESCRIPTION_MAX) {
            throw NexoraException.validation("description", "TOO_LONG",
                    "A description is at most %d characters.".formatted(EventEntity.DESCRIPTION_MAX));
        }
        if (visibility.requiresCommunity()) {
            requireCommunityHost(command.communityId(), hostId);
        } else if (command.communityId() != null) {
            // A community was named and the visibility does not use it. Refused rather than silently ignored: the
            // caller meant the event to be scoped to the community, and storing a community_id that no gate reads
            // would make the event world-readable while looking scoped.
            throw NexoraException.validation("visibility", "COMMUNITY_REQUIRES_VISIBILITY",
                    "Set the visibility to COMMUNITY to scope this event to a community.");
        }
        events.lockCreationHost(hostId);
        if (events.countByHostSince(hostId, now.minus(Duration.ofDays(1))) >= MAX_PER_DAY) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.EVENT_CREATE, RateLimiter.userKey(hostId));

        UUID eventId = Uuid7.generate();
        EventEntity event;
        try {
            event = EventEntity.create(eventId, hostId, command.communityId(), null,
                    command.title(), trimToNull(command.description()), visibility,
                    command.startsAt(), command.endsAt(),
                    command.timezone() == null ? defaultTimezone(actor) : command.timezone(),
                    command.online(), command.onlineUrl(), trimToNull(command.locationName()),
                    command.locationLat(), command.locationLon(), now);
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation("event", "INVALID", e.getMessage());
        }

        if (command.coverMediaId() != null) {
            // Claimed as a POST attachment: `media`'s AttachmentType has no EVENT_COVER value, and adding one
            // needs a schema change to media_asset's check constraint. Using POST is honest rather than clever —
            // it means the asset is claimed and off the orphan reaper's list, which is the property that matters —
            // and it is recorded here so nobody reads the value as meaning the asset is on a post.
            List<UUID> attached = media.attach(hostId, MediaAccess.AttachmentTarget.POST, eventId,
                    List.of(command.coverMediaId()));
            if (!attached.isEmpty()) {
                event.setCoverMediaId(attached.getFirst());
            }
        }

        events.save(event);

        // The host attends their own event. Same transaction — see the method comment.
        attendees.save(EventAttendeeEntity.of(eventId, hostId, RsvpStatus.GOING, now));
        events.adjustCounts(eventId, 1, 0);
        scheduleReminders(eventId, hostId, command.startsAt());

        log.info("Event {} created by {} as {} starting {}", eventId, hostId, visibility,
                command.startsAt());
        // Re-read before projecting, exactly as rsvp does. adjustCounts is a native UPDATE declared
        // clearAutomatically, so the entity above is detached and still carries goingCount = 0 — the
        // host's own attendance would be written to the database and missing from the response that
        // reports it. The row is in the persistence context's way, so this is a cheap load.
        return projector.project(actor, events.findAnyById(eventId).orElseThrow(), clock.instant());
    }

    /**
     * Refuses a time that cannot be right.
     *
     * <p>Both bounds are product decisions rather than technical ones. The past bound has five minutes of
     * tolerance because a client's clock and the server's disagree and a user creating an event "now" should not be
     * refused. The future bound exists because a date two years out is almost always a typo in the year, and the
     * failure mode of accepting it is an event that sits in nobody's list and reminds nobody.
     */
    private void validateTiming(Instant startsAt, Instant endsAt, Instant now) {
        if (startsAt == null) {
            throw NexoraException.validation("startsAt", "REQUIRED", "When does it start?");
        }
        if (startsAt.isBefore(now.minus(PAST_TOLERANCE))) {
            throw NexoraException.validation("startsAt", "IN_THE_PAST",
                    "That start time has already passed.");
        }
        if (startsAt.isAfter(now.plus(FUTURE_HORIZON))) {
            throw NexoraException.validation("startsAt", "TOO_FAR_AHEAD",
                    "Events can be scheduled up to two years ahead.");
        }
        if (endsAt != null && !endsAt.isAfter(startsAt)) {
            throw NexoraException.validation("endsAt", "BEFORE_START",
                    "The end has to be after the start.");
        }
    }

    /**
     * Checks that the host may create an event in this community.
     *
     * <p>Three checks in the same order {@code posts} uses for a community post, and for the same reasons: the
     * container's read gate first (so a private community answers 404), then active membership (reading is not
     * writing), then the ban (which outlives membership, so a banned account has no membership row for the second
     * check to fail on).
     */
    private void requireCommunityHost(UUID communityId, UUID hostId) {
        if (communityId == null) {
            throw NexoraException.validation("communityId", "REQUIRED",
                    "A community event needs a community.");
        }
        if (!communities.canReadContent(communityId, hostId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        if (!communities.isActiveMember(communityId, hostId)
                || communities.isBanned(communityId, hostId)) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
    }

    /**
     * The timezone to use when the caller names none.
     *
     * <p>{@code UTC}, and that is a deliberate fallback rather than a good default. The right answer is the zone
     * the host was in when they typed "7pm", and only the client knows it — so every client sends one, and this
     * exists for the case where none arrives.
     *
     * <p>The host's <em>account</em> timezone would be a tempting substitute and is worse: it is a stored
     * preference that is often stale (somebody who set it once and has since moved), so an event created on a
     * phone in Berlin would be labelled Asia/Kolkata with no indication anything was guessed. UTC is visibly
     * wrong, which is the property that gets it noticed and fixed rather than silently misleading attendees.
     */
    private String defaultTimezone(NexoraPrincipal actor) {
        return "UTC";
    }

    // ------------------------------------------------------------------ read

    @Transactional(readOnly = true)
    public EventView get(NexoraPrincipal viewer, UUID eventId) {
        EventEntity event = events.findAnyById(eventId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND));
        gate.enforce(viewer, event);
        return projector.project(viewer, event, clock.instant());
    }

    /**
     * Upcoming public events, soonest first.
     *
     * <p>Ascending order, which is the opposite of every other list in the product and is what an events list
     * needs — see {@code EventRepository}. The gate still runs over the candidates, because a public event's host
     * may have blocked the viewer.
     */
    @Transactional(readOnly = true)
    public Page<EventView> discover(NexoraPrincipal viewer, Integer limit, String cursor) {
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_DISCOVERY);
        Instant now = clock.instant();

        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_DISCOVERY, filterHash);
        VisiblePage<EventEntity> page = scanVisible(size, boundary(decoded),
                (after, fetch) -> events.findUpcoming(now,
                        after == null ? null : after.at(), after == null ? null : after.id(), Limit.of(fetch)),
                rows -> gate.visible(viewer, rows),
                EventService::eventBoundary);

        return Page.of(projector.projectAll(viewer, page.items(), now),
                nextCursor(page.next(), viewerId, ENDPOINT_DISCOVERY, filterHash));
    }

    /** Upcoming public events starting on the requested inclusive UTC calendar dates. */
    @Transactional(readOnly = true)
    public Page<EventView> discoverByDate(NexoraPrincipal viewer, String from, String through,
                                          Integer limit, String cursor) {
        LocalDate first = discoveryDate("from", from);
        LocalDate last = discoveryDate("through", through);
        if (last.isBefore(first)) {
            throw NexoraException.validation("through", "BEFORE_FROM", "The last date must not precede the first.");
        }
        Instant now = clock.instant();
        Instant lower = first.atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant upper = last.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant();
        Instant effectiveLower = lower.isBefore(now) ? now : lower;
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        String filter = SignedCursor.filterHash(ENDPOINT_DISCOVERY_DATE, first, last);
        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_DISCOVERY_DATE, filter);
        if (!effectiveLower.isBefore(upper)) {
            return Page.last(List.of());
        }
        return boundedProjectedEventPage(viewer, size, boundary(decoded), ENDPOINT_DISCOVERY_DATE, filter,
                (after, fetch) -> after == null
                        ? events.findUpcomingInDateRangeFirst(effectiveLower, upper, Limit.of(fetch))
                        : events.findUpcomingInDateRangeAfter(effectiveLower, upper, after.at(), after.id(), Limit.of(fetch)),
                item -> true);
    }

    private static LocalDate discoveryDate(String field, String value) {
        if (value != null && value.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
            try {
                LocalDate date = LocalDate.parse(value);
                if (date.getYear() >= 1) {
                    return date;
                }
            } catch (DateTimeParseException ignored) {
                // Same validation receipt for malformed calendar values.
            }
        }
        throw NexoraException.validation(field, "INVALID_DATE", "Use a UTC date like 2026-12-31.");
    }

    /** Events the caller hosts or has answered, most recent first. */
    @Transactional(readOnly = true)
    public Page<EventView> mine(NexoraPrincipal actor, Integer limit, String cursor) {
        UUID viewerId = actor.userId();
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        String filter = SignedCursor.filterHash(ENDPOINT_MINE);
        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_MINE, filter);
        return boundedProjectedEventPage(actor, size, boundary(decoded), ENDPOINT_MINE, filter,
                (after, fetch) -> after == null ? events.findMineFirst(viewerId, fetch)
                        : events.findMineAfter(viewerId, after.at(), after.id(), fetch),
                view -> viewerId.equals(view.hostId()) || view.viewerRsvp() == RsvpStatus.GOING
                        || view.viewerRsvp() == RsvpStatus.INTERESTED);
    }

    /** Invitations the caller has received, ordered by the event's start time, soonest first. */
    @Transactional(readOnly = true)
    public Page<EventView> invitations(NexoraPrincipal actor, Integer limit, String cursor) {
        UUID viewerId = actor.userId();
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        String filter = SignedCursor.filterHash(ENDPOINT_INVITES);
        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_INVITES, filter);
        return boundedProjectedEventPage(actor, size, boundary(decoded), ENDPOINT_INVITES, filter,
                (after, fetch) -> after == null ? events.findInvitationsFirst(viewerId, fetch)
                        : events.findInvitationsAfter(viewerId, after.at(), after.id(), fetch),
                EventView::viewerInvited);
    }

    static final int OWN_EVENT_SCAN_MAX = 500;
    private static final int OWN_EVENT_SCAN_BATCH = 50;

    /** Bounded current authorized projection, never expose a raw cursor or false terminal. */
    private Page<EventView> boundedProjectedEventPage(NexoraPrincipal actor, int size, ListBoundary after,
            String endpoint, String filter, java.util.function.BiFunction<ListBoundary, Integer, List<EventEntity>> fetch,
            java.util.function.Predicate<EventView> ownsContext) {
        List<EventView> visible = new ArrayList<>(size + 1);
        UUID viewerId = actor == null || actor.isAnonymous() ? null : actor.userId();
        Instant now = clock.instant();
        int scanned = 0;
        while (scanned < OWN_EVENT_SCAN_MAX) {
            int take = Math.min(OWN_EVENT_SCAN_BATCH, OWN_EVENT_SCAN_MAX - scanned);
            List<EventEntity> fetched = fetch.apply(after, take + 1);
            boolean more = fetched.size() > take;
            List<EventEntity> window = more ? fetched.subList(0, take) : fetched;
            if (window.isEmpty()) {
                return Page.last(visible);
            }
            for (EventView item : projector.projectAll(actor, gate.visible(actor, window), now)) {
                if (ownsContext.test(item)) {
                    visible.add(item);
                    if (visible.size() > size) {
                        return projectedEventContinuation(visible.subList(0, size), viewerId, endpoint, filter);
                    }
                }
            }
            if (!more) {
                return Page.last(visible);
            }
            after = eventBoundary(window.getLast());
            scanned += window.size();
        }
        if (visible.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return projectedEventContinuation(visible, viewerId, endpoint, filter);
    }

    private Page<EventView> projectedEventContinuation(List<EventView> items, UUID viewerId, String endpoint, String filter) {
        EventView tail = items.getLast();
        return Page.of(items, nextCursor(new ListBoundary(tail.startsAt(), tail.id()), viewerId, endpoint, filter));
    }

    /** Upcoming events in a community, soonest first. Gated by the community's own read rule. */
    @Transactional(readOnly = true)
    public List<EventView> inCommunity(NexoraPrincipal viewer, UUID communityId) {
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        if (!communities.canReadContent(communityId, viewerId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        Instant now = clock.instant();
        List<EventEntity> rows = events.findUpcomingInCommunity(communityId, now,
                Limit.of(DISCOVERY_PAGE_MAX));
        return projector.projectAll(viewer, gate.visible(viewer, rows), now);
    }

    /**
     * Searches events by title, location and description.
     *
     * <p>Module-owned, like {@code /communities/search} and {@code /pages/search}, rather than an {@code EVENT}
     * document in the universal index: only this module can answer whether a viewer may see a community or
     * invite-only event, so only this module can gate the result. Every candidate goes through
     * {@link EventGate#visible} — the same batch gate discovery uses — so a {@code FRIENDS} event reaches only the
     * host's friends, a {@code COMMUNITY} event only people the community admits, and a {@code PRIVATE} one only
     * its invitees, co-hosts and host. Blocks either way are applied by the privacy stage of that gate.
     *
     * <p>Date-ordered rather than relevance-ordered, and paginated. An event is a thing at a time, so "soonest
     * first" is the ordering somebody browsing events expects, and a date keyset is stable between pages where a
     * relevance score would not be. {@code upcoming=false} includes past events, newest first.
     *
     * <p>The continuation uses only the last visible result. Candidate-boundary keys stay inside the bounded
     * visibility scan because a signed cursor does not conceal its payload.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for an over-long query, {@code INVALID_CURSOR} for a cursor
     *         issued to someone else or for a different query or {@code upcoming} value, {@code RATE_LIMITED} when
     *         the shared search budget is spent
     */
    @Transactional(readOnly = true)
    public Page<EventView> search(NexoraPrincipal viewer, String query, Boolean upcoming,
                                  Integer limit, String cursor) {
        EventSearchQuery parsed = EventSearchQuery.parse(query, upcoming);
        if (parsed == null) {
            return Page.empty();
        }
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        String filterHash = parsed.filterHash();

        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, EventSearchQuery.ENDPOINT, filterHash);

        // The same budget as every other search surface, so splitting a scrape across event, community and people
        // search does not multiply it.
        rateLimiter.consumeOrThrow(RateLimitPolicy.SEARCH, viewerId == null
                ? RateLimiter.accountKey("anonymous")
                : RateLimiter.userKey(viewerId));

        String viewerParam = viewerId == null ? null : viewerId.toString();
        Instant now = clock.instant();
        VisiblePage<EventEntity> page = scanVisible(size, boundary(decoded), (after, fetch) -> {
            boolean first = after == null;
            Instant afterAt = first ? Instant.EPOCH : after.at();
            String afterId = first ? "00000000-0000-0000-0000-000000000000" : after.id().toString();
            return parsed.upcoming()
                    ? events.searchAscending(parsed.text(), parsed.contains(), viewerParam, true, now,
                            first, afterAt, afterId, fetch)
                    : events.searchDescending(parsed.text(), parsed.contains(), viewerParam,
                            first, afterAt, afterId, fetch);
        }, rows -> gate.visible(viewer, rows),
                // These repository searches intentionally keyset on starts_at truncated to milliseconds.
                row -> new ListBoundary(row.getStartsAt().truncatedTo(java.time.temporal.ChronoUnit.MILLIS),
                        row.getId()));

        return Page.of(projector.projectAll(viewer, page.items(), now),
                nextCursor(page.next(), viewerId, EventSearchQuery.ENDPOINT, filterHash));
    }

    /**
     * The attendee roster. Host and co-hosts only.
     *
     * <p>{@code 404} rather than {@code 403} for a non-manager who can see the event, which is a deliberate
     * exception to this module's own pattern: the roster is not a resource whose existence is worth confirming, and
     * a {@code 403} would tell a viewer there is a list to be seen. The event itself is still readable.
     */
    @Transactional(readOnly = true)
    public Page<EventAttendeeView> roster(NexoraPrincipal actor, UUID eventId, RsvpStatus status,
                                          Integer limit, String cursor) {
        EventEntity event = events.findAnyById(eventId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND));
        gate.enforce(actor, event);
        if (!gate.canManage(actor.userId(), event)) {
            throw NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND);
        }

        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), ROSTER_PAGE_MAX);
        String filterHash = SignedCursor.filterHash(ENDPOINT_ROSTER, eventId, status);
        Optional<Cursor> decoded = cursors.decode(cursor, actor.userId(), ENDPOINT_ROSTER, filterHash);

        Collection<String> statuses = status == null
                ? List.of(RsvpStatus.GOING.name(), RsvpStatus.INTERESTED.name(),
                        RsvpStatus.NOT_GOING.name())
                : List.of(status.name());

        // Profile-gated projection can withhold attendees even for a legitimate manager.
        VisiblePage<EventAttendeeView> page = scanVisible(size, boundary(decoded),
                (after, fetch) -> after == null
                        ? attendees.findRoster(eventId, statuses, Limit.of(fetch))
                        : attendees.findRosterAfter(eventId, statuses, after.at(), after.id(), Limit.of(fetch)),
                rows -> projector.projectRoster(actor, eventId, rows),
                row -> new ListBoundary(row.getUpdatedAt(), row.getUserId()),
                view -> new ListBoundary(view.respondedAt(), view.userId()));

        return Page.of(page.items(), nextCursor(page.next(), actor.userId(), ENDPOINT_ROSTER, filterHash));
    }

    // ------------------------------------------------------------------ viewer-safe pagination

    private record ListBoundary(Instant at, UUID id) {
    }

    private record VisiblePage<T>(List<T> items, ListBoundary next) {
    }

    private static ListBoundary eventBoundary(EventEntity event) {
        return new ListBoundary(event.getStartsAt(), event.getId());
    }

    /** Accept pre-existing millisecond cursors, and retain full precision in newly issued ones. */
    private static ListBoundary boundary(Optional<Cursor> decoded) {
        return decoded.map(cursor -> {
            Instant at;
            try {
                at = Instant.ofEpochMilli(Long.parseLong(cursor.sortKey()));
            } catch (NumberFormatException oldFormatDidNotMatch) {
                at = CursorKeys.instant(cursor.sortKey());
            }
            return new ListBoundary(at, cursor.lastId());
        }).orElse(null);
    }

    private String nextCursor(ListBoundary next, UUID viewerId, String endpoint, String filterHash) {
        return next == null ? null : cursors.encode(new Cursor(next.at().toString(), next.id(),
                viewerId, endpoint, filterHash, clock.instant()));
    }

    private static <T> VisiblePage<T> scanVisible(int size, ListBoundary after,
            java.util.function.BiFunction<ListBoundary, Integer, List<T>> fetch,
            java.util.function.Function<List<T>, List<T>> visibility,
            java.util.function.Function<T, ListBoundary> key) {
        return scanVisible(size, after, fetch, visibility, key, key);
    }

    /**
     * Scan candidates privately in bounded batches, preserving repository order. Return only the next
     * visible boundary (never an inaccessible candidate's UUID or time, even in a signed cursor).
     * A page may be short at the work bound. If the whole bounded scan is withheld, return terminal empty
     * rather than reveal a concealed boundary. A continuation on a short nonempty page can safely resume.
     */
    private static <S, T> VisiblePage<T> scanVisible(int size, ListBoundary after,
            java.util.function.BiFunction<ListBoundary, Integer, List<S>> fetch,
            java.util.function.Function<List<S>, List<T>> visibility,
            java.util.function.Function<S, ListBoundary> candidateKey,
            java.util.function.Function<T, ListBoundary> visibleKey) {
        int fetchSize = Math.max(VISIBILITY_SCAN_MIN_BATCH, size + 1);
        List<T> visible = new ArrayList<>(size + 1);
        boolean exhausted = false;
        for (int batch = 0; batch < VISIBILITY_SCAN_BATCHES; batch++) {
            List<S> rows = fetch.apply(after, fetchSize);
            if (rows.isEmpty()) {
                exhausted = true;
                break;
            }
            for (T item : visibility.apply(rows)) {
                visible.add(item);
                if (visible.size() > size) {
                    List<T> page = List.copyOf(visible.subList(0, size));
                    return new VisiblePage<>(page, visibleKey.apply(page.getLast()));
                }
            }
            if (rows.size() < fetchSize) {
                exhausted = true;
                break;
            }
            after = candidateKey.apply(rows.getLast());
        }
        return new VisiblePage<>(List.copyOf(visible),
                exhausted || visible.isEmpty() ? null : visibleKey.apply(visible.getLast()));
    }

    // ------------------------------------------------------------------ update

    /**
     * Changes an event. Host or co-host.
     *
     * <p>Null means "leave it". A material change to the time or the venue raises {@code EventRescheduled} and
     * rewrites the reminders; a change to the title or the description raises nothing. That distinction is the
     * whole reason the entity's mutators return a boolean: notifying attendees about a typo fix is how event
     * notifications get muted, and then the one that moved the start by three hours is muted too.
     */
    @Transactional
    public EventView update(NexoraPrincipal actor, UUID eventId, UpdateCommand command) {
        EventEntity event = requireLockedManageable(actor, eventId);
        if (event.isCancelled()) {
            throw NexoraException.validation("state", "CANCELLED",
                    "A cancelled event can't be edited.");
        }
        Instant now = clock.instant();
        Instant previousStart = event.getStartsAt();
        boolean timeChanged = false;
        boolean venueChanged = false;

        if (command.title() != null) {
            String title = command.title().trim();
            if (title.isEmpty() || title.length() > EventEntity.TITLE_MAX) {
                throw NexoraException.validation("title", "INVALID",
                        "A title is 1–%d characters.".formatted(EventEntity.TITLE_MAX));
            }
            event.retitle(title);
        }
        if (command.description() != null) {
            if (command.description().length() > EventEntity.DESCRIPTION_MAX) {
                throw NexoraException.validation("description", "TOO_LONG",
                        "A description is at most %d characters."
                                .formatted(EventEntity.DESCRIPTION_MAX));
            }
            event.describe(trimToNull(command.description()));
        }
        if (command.visibility() != null) {
            try {
                if (command.visibility().requiresCommunity()) {
                    requireCommunityHost(event.getCommunityId(), event.getHostId());
                }
                event.changeVisibility(command.visibility());
            } catch (IllegalArgumentException e) {
                throw NexoraException.validation("visibility", "INVALID", e.getMessage());
            }
        }
        if (command.startsAt() != null) {
            validateTiming(command.startsAt(), command.endsAt(), now);
            try {
                timeChanged = event.reschedule(command.startsAt(), command.endsAt(),
                        command.timezone());
            } catch (IllegalArgumentException e) {
                throw NexoraException.validation("startsAt", "INVALID", e.getMessage());
            }
        }
        if (command.relocate()) {
            try {
                venueChanged = event.relocate(command.online(), command.onlineUrl(),
                        trimToNull(command.locationName()), command.locationLat(),
                        command.locationLon());
            } catch (IllegalArgumentException e) {
                throw NexoraException.validation("onlineUrl", "INVALID", e.getMessage());
            }
        }
        if (command.coverMediaId() != null) {
            List<UUID> attached = media.attach(event.getHostId(),
                    MediaAccess.AttachmentTarget.POST, eventId, List.of(command.coverMediaId()));
            if (!attached.isEmpty()) {
                event.setCoverMediaId(attached.getFirst());
            }
        }

        events.save(event);

        if (timeChanged) {
            // Reminders are rewritten in the same transaction, so a moved event cannot keep one pointing at its
            // old time. sent_at is cleared, which means somebody reminded about the old date is reminded about the
            // new one — correct, and the reason rescheduleFor clears it.
            for (EventReminderEntity reminder : reminders.findForEvent(eventId)) {
                reminder.rescheduleFor(event.getStartsAt());
            }
            // Moving the existing rows is not enough. scheduleReminders skips a lead whose due time has already
            // passed, so an event created for tonight has no day-before reminder — and if it is then moved a week
            // out, moving its three rows leaves it still without one. The lead set is re-derived per attendee so a
            // reschedule produces the reminders the new start time deserves.
            //
            // Driven off the attendee rows rather than the reminder rows, because an attendee can legitimately
            // have none: somebody who answered an event starting in two minutes had every lead in the past. Keying
            // off reminders would leave exactly that person with no reminders after the event moved a week out.
            // scheduleReminders is idempotent on (event, user, lead), so the rows just moved are not duplicated.
            for (UUID attendeeId : attendees.findNotifiable(eventId, Limit.of(MAX_NOTIFY))) {
                scheduleReminders(eventId, attendeeId, event.getStartsAt());
            }
        }
        if (timeChanged || venueChanged) {
            domainEvents.publish(new EventEvents.EventRescheduled(Uuid7.generate(), eventId,
                    event.getHostId(), previousStart, event.getStartsAt(), venueChanged,
                    attendees.findNotifiable(eventId, Limit.of(MAX_NOTIFY)), now));
            log.info("Event {} rescheduled by {} (timeChanged={}, venueChanged={})",
                    eventId, actor.userId(), timeChanged, venueChanged);
        }
        return projector.project(actor, event, clock.instant());
    }

    /**
     * Cancels an event. Host or co-host.
     *
     * <p>Not a delete: the event stays readable with its reason and its roster, because the people who said they
     * were going need to find out and an event that vanishes tells them nothing. Unsent reminders are removed —
     * a reminder for a cancelled event is the worst notification in the product.
     */
    @Transactional
    public EventView cancel(NexoraPrincipal actor, UUID eventId, String reason) {
        EventEntity event = requireLockedManageable(actor, eventId);
        if (event.isCancelled()) {
            return projector.project(actor, event, clock.instant());
        }
        Instant now = clock.instant();
        try {
            event.cancel(reason);
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation("reason", "REQUIRED",
                    "Tell attendees why it's cancelled.");
        }
        events.save(event);

        List<UUID> notify = attendees.findNotifiable(eventId, Limit.of(MAX_NOTIFY));
        reminders.findForEvent(eventId).stream()
                .filter(reminder -> !reminder.isSent())
                .forEach(reminders::delete);

        domainEvents.publish(new EventEvents.EventCancelled(Uuid7.generate(), eventId,
                event.getHostId(), notify, now));
        log.info("Event {} cancelled by {}; {} attendee(s) to notify", eventId, actor.userId(),
                notify.size());
        return projector.project(actor, event, clock.instant());
    }

    // ------------------------------------------------------------------ rsvp

    /**
     * Records or changes the caller's answer.
     *
     * <p>Idempotent: answering the same way twice changes nothing and is not an error. Reminders follow the answer
     * — scheduled for {@code GOING} and {@code INTERESTED}, removed for {@code NOT_GOING} — which is why an
     * explicit decline is stored rather than deleting the row.
     */
    @Transactional
    public EventView rsvp(NexoraPrincipal actor, UUID eventId, RsvpStatus status) {
        EventEntity event = events.findAnyById(eventId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND));
        gate.enforce(actor, event);
        if (!currentMutation.lockAndRefresh(event)) {
            throw NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND);
        }
        gate.enforce(actor, event);

        Instant now = clock.instant();
        if (!event.getState().acceptsAttendance() || event.hasFinished(now)) {
            throw NexoraException.validation("state", "CLOSED",
                    event.isCancelled() ? "This event was cancelled." : "This event has finished.");
        }

        UUID userId = actor.userId();
        Optional<EventAttendeeEntity> existing = attendees.find(eventId, userId);
        RsvpStatus previous = existing.map(EventAttendeeEntity::getStatus).orElse(null);
        if (previous == status) {
            return projector.project(actor, event, clock.instant());
        }

        if (existing.isPresent()) {
            existing.get().respond(status, now);
            attendees.save(existing.get());
        } else {
            attendees.save(EventAttendeeEntity.of(eventId, userId, status, now));
        }

        int goingDelta = (status.countsAsGoing() ? 1 : 0)
                - (previous != null && previous.countsAsGoing() ? 1 : 0);
        int interestedDelta = (status.countsAsInterested() ? 1 : 0)
                - (previous != null && previous.countsAsInterested() ? 1 : 0);
        if (goingDelta != 0 || interestedDelta != 0) {
            events.adjustCounts(eventId, goingDelta, interestedDelta);
        }

        if (status.wantsReminders()) {
            scheduleReminders(eventId, userId, event.getStartsAt());
        } else {
            reminders.deleteForAttendee(eventId, userId);
        }

        log.debug("Event {} RSVP by {}: {} -> {}", eventId, userId, previous, status);
        return projector.project(actor, events.findAnyById(eventId).orElseThrow(), clock.instant());
    }

    /**
     * Writes the reminder rows for one attendee, idempotently.
     *
     * <p>One row per allowed lead time, skipping leads that are already in the past — a reminder due before it was
     * created would fire on the next pass, which is a notification for something the person just did.
     */
    private void scheduleReminders(UUID eventId, UUID userId, Instant startsAt) {
        Instant now = clock.instant();
        for (int lead : EventReminderEntity.ALLOWED_LEAD_MINUTES) {
            Instant due = startsAt.minus(Duration.ofMinutes(lead));
            if (due.isBefore(now)) {
                continue;
            }
            if (reminders.find(eventId, userId, lead).isPresent()) {
                continue;
            }
            reminders.save(EventReminderEntity.of(Uuid7.generate(), eventId, userId, lead, startsAt));
        }
    }

    // ------------------------------------------------------------------ invitations

    /**
     * Invites accounts to an event. Host or co-host.
     *
     * <p>Each invitee is gated on their own {@link PrivacySetting#WHO_CAN_INVITE_TO_EVENT}, which defaults to
     * friends-of-friends. An invitee whose setting refuses is skipped rather than failing the batch: a form naming
     * twenty people must not fail because one of them has a strict setting.
     *
     * <p>The setting is the invitee's own, not the host's — the question is "who may reach me", and only the person
     * being reached gets to answer it.
     *
     * <p>The rate limit is spent per invitee, not per call, so one request naming 200 people costs 200 tokens.
     *
     * @return the invitees actually invited
     */
    @Transactional
    public List<UUID> invite(NexoraPrincipal actor, UUID eventId, List<UUID> inviteeIds) {
        EventEntity event = requireLockedManageable(actor, eventId);
        Instant now = clock.instant();
        if (!event.getState().acceptsAttendance() || event.hasFinished(now)) {
            throw NexoraException.validation("state", "CLOSED",
                    "This event is no longer accepting invitations.");
        }
        if (inviteeIds == null || inviteeIds.isEmpty()) {
            return List.of();
        }
        if (inviteeIds.size() > MAX_INVITEES_PER_CALL) {
            throw NexoraException.validation("inviteeIds", "TOO_MANY",
                    "Up to %d people at a time.".formatted(MAX_INVITEES_PER_CALL));
        }

        UUID inviterId = actor.userId();
        List<UUID> invited = new ArrayList<>();

        for (UUID inviteeId : new LinkedHashSet<>(inviteeIds)) {
            if (inviteeId == null || inviteeId.equals(inviterId)) {
                continue;
            }
            if (invites.isInvited(eventId, inviteeId)) {
                continue;
            }
            // One token per invitee. Spent before the privacy check so a caller cannot probe settings for free.
            rateLimiter.consumeOrThrow(RateLimitPolicy.EVENT_INVITE, RateLimiter.userKey(inviterId));

            boolean permitted = privacy.canInteract(actor, inviteeId,
                    PrivacySetting.WHO_CAN_INVITE_TO_EVENT, ErrorCode.EVENT_INVITE_NOT_PERMITTED)
                    .isAllowed();
            if (!permitted) {
                continue;
            }

            invites.save(EventInviteEntity.of(eventId, inviteeId, inviterId, now));
            domainEvents.publish(new EventEvents.EventInvited(Uuid7.generate(), eventId, inviterId,
                    inviteeId, event.getStartsAt(), now));
            invited.add(inviteeId);
        }

        log.info("Event {} invited {} of {} requested by {}", eventId, invited.size(),
                inviteeIds.size(), inviterId);
        return List.copyOf(invited);
    }

    // ------------------------------------------------------------------ co-hosts

    /**
     * Adds a co-host. Host only.
     *
     * <p>Host only rather than manager only: a co-host who could add co-hosts could dilute the host's control over
     * their own event, and the recovery path is a support ticket. The co-host must already be attending, for the
     * same reason a community's ownership can only pass to a member — handing management of an event to somebody
     * who has not said they are coming is handing it to somebody who may not know they have it.
     */
    @Transactional
    public EventView addCohost(NexoraPrincipal actor, UUID eventId, UUID userId) {
        boolean locked = !events.lockCohostMutation(eventId, actor.userId(), false).isEmpty();
        EventEntity event = events.findAnyById(eventId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND));
        gate.enforce(actor, event);
        if (!event.getHostId().equals(actor.userId())) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        if (!locked) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        if (userId == null || userId.equals(event.getHostId())) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }
        if (cohosts.isCohost(eventId, userId)) {
            return projector.project(actor, event, clock.instant());
        }
        if (cohosts.findCohostIds(eventId, Limit.of(MAX_COHOSTS + 1)).size() >= MAX_COHOSTS) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        boolean attending = attendees.find(eventId, userId)
                .map(row -> row.getStatus().wantsReminders())
                .orElse(false);
        if (!attending) {
            throw NexoraException.validation("userId", "NOT_ATTENDING",
                    "They need to be going to the event before they can co-host it.");
        }

        cohosts.save(EventCohostEntity.of(eventId, userId, clock.instant()));
        log.info("Event {} co-host {} added by {}", eventId, userId, actor.userId());
        return projector.project(actor, event, clock.instant());
    }

    /** Removes a co-host. Host only, or the co-host removing themselves. */
    @Transactional
    public EventView removeCohost(NexoraPrincipal actor, UUID eventId, UUID userId) {
        boolean selfRemoval = actor.userId().equals(userId);
        boolean locked = !events.lockCohostMutation(eventId, actor.userId(), selfRemoval).isEmpty();
        EventEntity event = events.findAnyById(eventId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND));
        gate.enforce(actor, event);
        boolean isHost = event.getHostId().equals(actor.userId());
        if (!isHost && !selfRemoval) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        if (!locked) {
            // A visible non-cohost stepping down remains a no-op. Never delete a role that appeared
            // concurrently when we did not acquire the scoped event lock.
            if (isHost || cohosts.isCohost(eventId, actor.userId())) {
                throw NexoraException.conflict(ErrorCode.CONFLICT);
            }
            return projector.project(actor, event, clock.instant());
        }
        cohosts.find(eventId, userId).ifPresent(cohosts::delete);
        return projector.project(actor, event, clock.instant());
    }

    // ------------------------------------------------------------------ EventAccess

    @Override
    @Transactional(readOnly = true)
    public Optional<Summary> summary(UUID eventId) {
        return events.findAnyById(eventId)
                .filter(event -> !event.isCancelled())
                .map(EventService::toSummary);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Summary> summaries(Collection<UUID> eventIds) {
        if (eventIds == null || eventIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Summary> byId = new LinkedHashMap<>();
        events.findAllByIdIn(Set.copyOf(eventIds)).forEach(event -> {
            if (!event.isCancelled()) {
                byId.put(event.getId(), toSummary(event));
            }
        });
        return Map.copyOf(byId);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Candidate> upcomingPublicCandidates(Instant from, Collection<UUID> excludeHostIds,
                                                    int limit) {
        Set<UUID> excluded = excludeHostIds == null ? Set.of() : Set.copyOf(excludeHostIds);
        // Over-fetched so the exclusion does not shorten the result below the ask, bounded at four times.
        int scan = Math.min(Math.max(limit * 4, limit), 400);
        List<Candidate> candidates = new ArrayList<>(limit);
        for (EventEntity event : events.findCandidates(from, Limit.of(scan))) {
            if (candidates.size() >= limit) {
                break;
            }
            if (excluded.contains(event.getHostId())) {
                continue;
            }
            candidates.add(new Candidate(event.getId(), event.getHostId(), event.getStartsAt(),
                    event.getGoingCount()));
        }
        return List.copyOf(candidates);
    }

    // ------------------------------------------------------------------ helpers

    /** Lock the current host/cohost event before loading its mutable entity and checking authority. */
    private EventEntity requireLockedManageable(NexoraPrincipal actor, UUID eventId) {
        boolean locked = !events.lockCohostMutation(eventId, actor.userId(), true).isEmpty();
        EventEntity event = requireManageable(actor, eventId);
        if (!locked) {
            // A role acquired between the two reads is not permission to mutate an unlocked event.
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        return event;
    }

    private EventEntity requireManageable(NexoraPrincipal actor, UUID eventId) {
        EventEntity event = events.findAnyById(eventId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.EVENT_NOT_FOUND));
        gate.enforce(actor, event);
        if (!gate.canManage(actor.userId(), event)) {
            // 403 rather than 404: the caller can plainly see the event, so pretending it is absent would make
            // them reload rather than understand.
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        return event;
    }

    private static Summary toSummary(EventEntity event) {
        return new Summary(event.getId(), event.getHostId(), event.getCommunityId(),
                event.getVisibility().name(), event.getState().name(), event.getStartsAt(),
                event.getGoingCount());
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    // ------------------------------------------------------------------ commands

    /** @param visibility defaults to {@code PUBLIC}; {@code COMMUNITY} requires {@code communityId} */
    public record CreateCommand(
            String title,
            String description,
            EventVisibility visibility,
            UUID communityId,
            UUID coverMediaId,
            Instant startsAt,
            Instant endsAt,
            String timezone,
            boolean online,
            String onlineUrl,
            String locationName,
            Double locationLat,
            Double locationLon
    ) {
    }

    /**
     * Null means "leave it alone".
     *
     * @param relocate whether the venue fields in this command should be applied at all. An explicit flag rather
     *                 than inferring it from nulls, because "clear the venue" and "leave the venue" are both
     *                 expressed with nulls and they are different instructions
     */
    public record UpdateCommand(
            String title,
            String description,
            EventVisibility visibility,
            UUID coverMediaId,
            Instant startsAt,
            Instant endsAt,
            String timezone,
            boolean relocate,
            boolean online,
            String onlineUrl,
            String locationName,
            Double locationLat,
            Double locationLon
    ) {
    }
}
