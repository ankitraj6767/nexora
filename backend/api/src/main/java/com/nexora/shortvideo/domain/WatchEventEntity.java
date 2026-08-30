package com.nexora.shortvideo.domain;

import com.nexora.shortvideo.api.WatchEventType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One watch telemetry row.
 *
 * <h2>Append-only, and reaped</h2>
 * Nothing updates a row here. The table is the raw signal a future recommendation model would train on, and it
 * is the highest-volume table in the product by an order of magnitude — one scrolling session produces dozens of
 * rows. {@code shortvideo_watch_event_reaper_idx} exists so a retention job can drop old rows cheaply, and
 * {@code WatchEventReaper} runs it: raw telemetry that is never deleted is a table that eventually decides the
 * database's size for reasons nobody remembers.
 *
 * <h2>{@code viewer_id} is nullable and is always set today</h2>
 * The schema allows an anonymous watch. This module does not: every read route requires a session, for the same
 * reason stories do — an anonymous watch is a row that no model can use and no person can be told about. The
 * column stays nullable so that a future signed-out surface does not need a migration.
 */
@Entity
@Table(name = "shortvideo_watch_event")
public class WatchEventEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "item_id", nullable = false, updatable = false)
    private UUID itemId;

    @Column(name = "viewer_id", updatable = false)
    private UUID viewerId;

    @Column(name = "event", nullable = false, length = 24, updatable = false)
    private String event;

    @Column(name = "watched_ms", updatable = false)
    private Integer watchedMs;

    @Column(name = "completion_ratio", updatable = false)
    private Float completionRatio;

    @Column(name = "replay_index", updatable = false)
    private Short replayIndex;

    @Column(name = "autoplay", nullable = false, updatable = false)
    private boolean autoplay = true;

    /**
     * Whether the client believed it was on a metered connection.
     *
     * <p>A client hint and treated as one. It is here because it is the only way to tell a low completion rate
     * caused by a bad network from one caused by a bad video, and getting that backwards would teach a future
     * model to demote videos watched on mobile data.
     */
    @Column(name = "is_metered", updatable = false)
    private Boolean metered;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected WatchEventEntity() {
        // JPA
    }

    public static WatchEventEntity of(UUID id, UUID itemId, UUID viewerId, WatchEventType event,
                                      Integer watchedMs, Float completionRatio, Short replayIndex,
                                      boolean autoplay, Boolean metered, Instant now) {
        WatchEventEntity row = new WatchEventEntity();
        row.id = id;
        row.itemId = itemId;
        row.viewerId = viewerId;
        row.event = event.name();
        row.watchedMs = watchedMs == null || watchedMs < 0 ? null : watchedMs;
        // Clamped rather than rejected: a client computing 1.0001 from float division has not made an error
        // worth failing a batch over, and the check constraint would turn it into a 500.
        row.completionRatio = completionRatio == null
                ? null
                : Math.max(0f, Math.min(1f, completionRatio));
        row.replayIndex = replayIndex;
        row.autoplay = autoplay;
        row.metered = metered;
        row.createdAt = now;
        return row;
    }

    public UUID getId() {
        return id;
    }

    public UUID getItemId() {
        return itemId;
    }

    public UUID getViewerId() {
        return viewerId;
    }

    public WatchEventType getEvent() {
        return WatchEventType.valueOf(event);
    }

    public Integer getWatchedMs() {
        return watchedMs;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "WatchEventEntity[id=%s, item=%s, event=%s]".formatted(id, itemId, event);
    }
}
