package com.nexora.shortvideo.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * Where one viewer stopped in one video.
 *
 * <p>One row per (item, viewer), overwritten. Kept apart from {@link WatchEventEntity} because the two answer
 * different questions with opposite lifetimes: the event table is an append-only history that a model reads and a
 * reaper truncates, and this is a single mutable "resume here" that the player reads. Deriving the resume point
 * from the event history would mean scanning it on every play, which is the read path.
 *
 * <p>Server-held rather than client-held so a video half-watched on a phone resumes on the web. That is also why
 * it is reaped on a longer horizon than the events: a resume point is useful for weeks and worthless after
 * months, and {@code shortvideo_progress_reaper_idx} is on {@code updated_at} for exactly that.
 */
@Entity
@Table(name = "shortvideo_progress")
@IdClass(WatchProgressEntity.Key.class)
public class WatchProgressEntity {

    @Id
    @Column(name = "item_id", nullable = false, updatable = false)
    private UUID itemId;

    @Id
    @Column(name = "viewer_id", nullable = false, updatable = false)
    private UUID viewerId;

    @Column(name = "position_ms", nullable = false)
    private int positionMs;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected WatchProgressEntity() {
        // JPA
    }

    public static WatchProgressEntity of(UUID itemId, UUID viewerId, int positionMs, Instant now) {
        WatchProgressEntity row = new WatchProgressEntity();
        row.itemId = itemId;
        row.viewerId = viewerId;
        row.positionMs = Math.max(0, positionMs);
        row.updatedAt = now;
        return row;
    }

    /**
     * Moves the resume point.
     *
     * <p>Accepts a position that moves backwards, unlike the story view's completed flag. Scrubbing back is a
     * deliberate act by the viewer and the resume point should follow it — refusing a backward move would make
     * the feature disagree with the last thing the person did.
     */
    public void moveTo(int positionMs, Instant now) {
        this.positionMs = Math.max(0, positionMs);
        this.updatedAt = now;
    }

    public UUID getItemId() {
        return itemId;
    }

    public UUID getViewerId() {
        return viewerId;
    }

    public int getPositionMs() {
        return positionMs;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID itemId;
        private UUID viewerId;

        public Key() {
        }

        public Key(UUID itemId, UUID viewerId) {
            this.itemId = itemId;
            this.viewerId = viewerId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(itemId, key.itemId) && Objects.equals(viewerId, key.viewerId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(itemId, viewerId);
        }
    }
}
