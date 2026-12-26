package com.nexora.events.domain;

import com.nexora.events.api.EventState;
import com.nexora.events.api.EventVisibility;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.ZoneId;
import java.util.UUID;

/**
 * One event.
 *
 * <h2>Coordinates are rounded on the way in, to about 110 m</h2>
 * {@code numeric(8,3)} is the column type and {@link #roundCoordinate} is what makes the value match it. Three
 * decimal places is roughly 110 m at the equator, which is enough to put a pin on the right block and not enough
 * to identify a flat. The rounding is here rather than at the controller so no future caller can bypass it: an
 * event is the one object in the product where a precise coordinate is both natural to send and a genuine safety
 * problem, because "where I will be at 8pm on Friday" is the most sensitive thing a social product can publish
 * about somebody.
 *
 * <h2>The timezone is the event's, not the reader's</h2>
 * {@code starts_at} is absolute and {@code timezone} says where "7pm" was meant. Both are needed: the instant
 * orders events correctly for a reader in another country, and the zone is what lets a client render "7pm IST"
 * rather than a converted time that nobody at the venue would recognise.
 */
@Entity
@Table(name = "events_event")
public class EventEntity {

    /** Matches {@code events_event.title}. */
    public static final int TITLE_MAX = 160;

    /** Matches {@code events_event.description}. */
    public static final int DESCRIPTION_MAX = 5000;

    /** Matches {@code events_event.location_name}. */
    public static final int LOCATION_NAME_MAX = 200;

    /** Matches {@code numeric(8,3)}. About 110 m. */
    private static final int COORDINATE_SCALE = 3;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "host_id", nullable = false, updatable = false)
    private UUID hostId;

    @Column(name = "community_id", updatable = false)
    private UUID communityId;

    @Column(name = "page_id", updatable = false)
    private UUID pageId;

    @Column(name = "title", nullable = false, length = TITLE_MAX)
    private String title;

    @Column(name = "description", length = DESCRIPTION_MAX)
    private String description;

    @Column(name = "visibility", nullable = false, length = 16)
    private String visibility = EventVisibility.PUBLIC.name();

    @Column(name = "cover_media_id")
    private UUID coverMediaId;

    @Column(name = "starts_at", nullable = false)
    private Instant startsAt;

    @Column(name = "ends_at")
    private Instant endsAt;

    @Column(name = "timezone", nullable = false, length = 64)
    private String timezone;

    @Column(name = "is_online", nullable = false)
    private boolean online;

    @Column(name = "online_url", length = 500)
    private String onlineUrl;

    @Column(name = "location_name", length = LOCATION_NAME_MAX)
    private String locationName;

    @Column(name = "location_lat", precision = 8, scale = COORDINATE_SCALE)
    private BigDecimal locationLat;

    @Column(name = "location_lon", precision = 8, scale = COORDINATE_SCALE)
    private BigDecimal locationLon;

    @Column(name = "going_count", nullable = false)
    private int goingCount;

    @Column(name = "interested_count", nullable = false)
    private int interestedCount;

    @Column(name = "state", nullable = false, length = 16)
    private String state = EventState.SCHEDULED.name();

    @Column(name = "cancel_reason", length = 500)
    private String cancelReason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Maintained by the {@code events_event_touch} trigger, so the database owns it. */
    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    protected EventEntity() {
        // JPA
    }

    /**
     * Builds an event.
     *
     * <p>Validates the combinations the schema's check constraints also enforce, so a bad request is a field error
     * rather than a 500: an online event needs a url, an end must be after a start, and a
     * {@code COMMUNITY}-visibility event needs a community.
     */
    public static EventEntity create(UUID id,
                                     UUID hostId,
                                     UUID communityId,
                                     UUID pageId,
                                     String title,
                                     String description,
                                     EventVisibility visibility,
                                     Instant startsAt,
                                     Instant endsAt,
                                     String timezone,
                                     boolean online,
                                     String onlineUrl,
                                     String locationName,
                                     Double locationLat,
                                     Double locationLon,
                                     Instant now) {
        if (title == null || title.isBlank()) {
            throw new IllegalArgumentException("An event needs a title.");
        }
        if (startsAt == null) {
            throw new IllegalArgumentException("An event needs a start time.");
        }
        if (endsAt != null && !endsAt.isAfter(startsAt)) {
            throw new IllegalArgumentException("An event must end after it starts.");
        }
        if (online && !isSafeOnlineUrl(onlineUrl)) {
            throw new IllegalArgumentException("An online event needs an absolute HTTP or HTTPS join link.");
        }
        if (visibility.requiresCommunity() && communityId == null) {
            throw new IllegalArgumentException("A community event needs a community.");
        }
        if (!isValidZone(timezone)) {
            throw new IllegalArgumentException("Unknown timezone: " + timezone);
        }

        EventEntity event = new EventEntity();
        event.id = id;
        event.hostId = hostId;
        event.communityId = communityId;
        event.pageId = pageId;
        event.title = title.trim();
        event.description = description;
        event.visibility = visibility.name();
        event.startsAt = startsAt;
        event.endsAt = endsAt;
        event.timezone = timezone;
        event.online = online;
        event.onlineUrl = online ? onlineUrl.trim() : null;
        event.locationName = locationName;
        event.locationLat = roundCoordinate(locationLat);
        event.locationLon = roundCoordinate(locationLon);
        event.state = EventState.SCHEDULED.name();
        event.createdAt = now;
        return event;
    }

    /**
     * Rounds a coordinate to the column's precision.
     *
     * <p>{@code HALF_EVEN} rather than {@code HALF_UP}, so repeated writes of the same value do not drift and so
     * the rounding introduces no directional bias — a systematic bias would move every pin the same way, which
     * over a city is visible.
     */
    static BigDecimal roundCoordinate(Double value) {
        if (value == null || value.isNaN() || value.isInfinite()) {
            return null;
        }
        return BigDecimal.valueOf(value).setScale(COORDINATE_SCALE, RoundingMode.HALF_EVEN);
    }

    static boolean isValidZone(String timezone) {
        if (timezone == null || timezone.isBlank()) {
            return false;
        }
        try {
            ZoneId.of(timezone);
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    // ------------------------------------------------------------------ behaviour

    public void retitle(String title) {
        this.title = title;
    }

    public void describe(String description) {
        this.description = description;
    }

    public void setCoverMediaId(UUID coverMediaId) {
        this.coverMediaId = coverMediaId;
    }

    public void changeVisibility(EventVisibility visibility) {
        if (visibility.requiresCommunity() && communityId == null) {
            throw new IllegalArgumentException("A community event needs a community.");
        }
        this.visibility = visibility.name();
    }

    /**
     * Moves the event in time.
     *
     * @return true when the start actually changed, so the caller knows whether to raise
     *         {@code EventRescheduled} — a host who reopened the form and saved it unchanged must not notify
     *         everybody
     */
    public boolean reschedule(Instant startsAt, Instant endsAt, String timezone) {
        if (startsAt == null) {
            throw new IllegalArgumentException("An event needs a start time.");
        }
        if (endsAt != null && !endsAt.isAfter(startsAt)) {
            throw new IllegalArgumentException("An event must end after it starts.");
        }
        if (timezone != null && !isValidZone(timezone)) {
            throw new IllegalArgumentException("Unknown timezone: " + timezone);
        }
        boolean changed = !startsAt.equals(this.startsAt);
        this.startsAt = startsAt;
        this.endsAt = endsAt;
        if (timezone != null) {
            this.timezone = timezone;
        }
        return changed;
    }

    /** Valid absolute web URL for a user-opened joining link. No external fetch or DNS resolution. */
    static boolean isSafeOnlineUrl(String value) {
        if (value == null) return false;
        String trimmed = value.trim();
        if (trimmed.isEmpty() || trimmed.length() > 500) return false;
        try {
            java.net.URI uri = new java.net.URI(trimmed);
            String scheme = uri.getScheme();
            return uri.isAbsolute() && !uri.isOpaque()
                    && ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
                    && uri.getHost() != null && !uri.getHost().isBlank()
                    && uri.getRawUserInfo() == null
                    && uri.getPort() >= -1 && uri.getPort() <= 65535;
        } catch (java.net.URISyntaxException invalid) {
            return false;
        }
    }

    /**
     * Moves the event in space, online or off.
     *
     * @return true when the venue or the link changed
     */
    public boolean relocate(boolean online, String onlineUrl, String locationName,
                            Double locationLat, Double locationLon) {
        if (online && !isSafeOnlineUrl(onlineUrl)) {
            throw new IllegalArgumentException("An online event needs an absolute HTTP or HTTPS join link.");
        }
        String joinLink = online ? onlineUrl.trim() : null;
        BigDecimal lat = roundCoordinate(locationLat);
        BigDecimal lon = roundCoordinate(locationLon);
        boolean changed = this.online != online
                || !java.util.Objects.equals(this.onlineUrl, joinLink)
                || !java.util.Objects.equals(this.locationName, locationName)
                || !java.util.Objects.equals(this.locationLat, lat)
                || !java.util.Objects.equals(this.locationLon, lon);

        this.online = online;
        this.onlineUrl = joinLink;
        this.locationName = locationName;
        this.locationLat = lat;
        this.locationLon = lon;
        return changed;
    }

    /**
     * Cancels the event.
     *
     * <p>A reason is required. A cancellation with no reason is one every attendee has to ask about, and the host
     * is the only person who can answer.
     */
    public void cancel(String reason) {
        if (reason == null || reason.isBlank()) {
            throw new IllegalArgumentException("A cancellation needs a reason attendees can read.");
        }
        this.state = EventState.CANCELLED.name();
        this.cancelReason = reason.trim();
    }

    /** Marks it finished. Set by the completion worker, never by a host. */
    public void complete() {
        if (getState() == EventState.SCHEDULED) {
            this.state = EventState.COMPLETED.name();
        }
    }

    /**
     * Sets the attendance counters from counted totals.
     *
     * <p>SET rather than adjust, so the erasure participant can re-run. The request path uses a targeted
     * increment on the repository for correctness under concurrency; both exist on purpose, and the reason is
     * recorded on {@code EventRepository}.
     */
    public void setCounts(int going, int interested) {
        this.goingCount = Math.max(0, going);
        this.interestedCount = Math.max(0, interested);
    }

    // ------------------------------------------------------------------ questions

    /** Whether the event has finished, by the clock rather than by the flag. */
    public boolean hasFinished(Instant now) {
        Instant end = endsAt == null ? startsAt : endsAt;
        return end.isBefore(now);
    }

    public boolean isCancelled() {
        return getState() == EventState.CANCELLED;
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getHostId() {
        return hostId;
    }

    public UUID getCommunityId() {
        return communityId;
    }

    public UUID getPageId() {
        return pageId;
    }

    public String getTitle() {
        return title;
    }

    public String getDescription() {
        return description;
    }

    public EventVisibility getVisibility() {
        return EventVisibility.valueOf(visibility);
    }

    public UUID getCoverMediaId() {
        return coverMediaId;
    }

    public Instant getStartsAt() {
        return startsAt;
    }

    public Instant getEndsAt() {
        return endsAt;
    }

    public String getTimezone() {
        return timezone;
    }

    public boolean isOnline() {
        return online;
    }

    public String getOnlineUrl() {
        return onlineUrl;
    }

    public String getLocationName() {
        return locationName;
    }

    public Double getLocationLat() {
        return locationLat == null ? null : locationLat.doubleValue();
    }

    public Double getLocationLon() {
        return locationLon == null ? null : locationLon.doubleValue();
    }

    public int getGoingCount() {
        return goingCount;
    }

    public int getInterestedCount() {
        return interestedCount;
    }

    public EventState getState() {
        return EventState.valueOf(state);
    }

    public String getCancelReason() {
        return cancelReason;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    /** Never prints the title, the description, the venue or the join link. */
    @Override
    public String toString() {
        return "EventEntity[id=%s, host=%s, visibility=%s, state=%s, startsAt=%s]"
                .formatted(id, hostId, visibility, state, startsAt);
    }
}
