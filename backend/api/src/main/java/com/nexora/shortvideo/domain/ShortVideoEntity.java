package com.nexora.shortvideo.domain;

import com.nexora.privacy.api.Audience;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One short video.
 *
 * <h2>{@code post_id} is nullable in the schema and is always set here</h2>
 * The column is nullable because the migration was written before this module existed. Every row this code
 * creates has a companion post, written in the same transaction — see {@code ShortVideoService#publish}. The
 * nullable case is therefore not reachable by any current path, and the accessor's javadoc says so rather than
 * the code pretending it cannot happen: a null would produce a video with no comments, no reactions and no
 * report route, which is worth failing loudly on if it ever appears.
 *
 * <h2>The counters are advanced by telemetry and are not authoritative</h2>
 * {@code view_count}, {@code completion_count} and {@code replay_count} are denormalised from
 * {@code shortvideo_watch_event}. They are advanced by increment rather than recomputed, because the event table
 * is append-only and unbounded — a recount would scan every watch of a popular video on every watch of it. The
 * consequence is that they can drift upward if a client double-reports, which is why the telemetry path
 * deduplicates per (item, viewer, event) within a session window rather than trusting the counter to be
 * reconstructible.
 */
@Entity
@Table(name = "shortvideo_item")
public class ShortVideoEntity {

    /** Matches {@code shortvideo_item.caption}. */
    public static final int CAPTION_MAX = 2000;

    /** Matches {@code shortvideo_item_duration_bounded}: three minutes. */
    public static final int MAX_DURATION_MS = 180_000;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "author_id", nullable = false, updatable = false)
    private UUID authorId;

    @Column(name = "post_id")
    private UUID postId;

    @Column(name = "media_asset_id", nullable = false, updatable = false)
    private UUID mediaAssetId;

    @Column(name = "cover_media_id")
    private UUID coverMediaId;

    @Column(name = "caption", length = CAPTION_MAX)
    private String caption;

    @Column(name = "duration_ms", nullable = false, updatable = false)
    private int durationMs;

    @Column(name = "audience", nullable = false, length = 16)
    private String audience;

    @Column(name = "view_count", nullable = false)
    private long viewCount;

    @Column(name = "completion_count", nullable = false)
    private long completionCount;

    @Column(name = "replay_count", nullable = false)
    private long replayCount;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    protected ShortVideoEntity() {
        // JPA
    }

    public static ShortVideoEntity publish(UUID id, UUID authorId, UUID mediaAssetId, UUID coverMediaId,
                                           String caption, int durationMs, Audience audience, Instant now) {
        if (mediaAssetId == null) {
            throw new IllegalArgumentException("A short video needs a media asset.");
        }
        if (durationMs <= 0 || durationMs > MAX_DURATION_MS) {
            throw new IllegalArgumentException(
                    "A short video is between 1 ms and %d ms.".formatted(MAX_DURATION_MS));
        }
        ShortVideoEntity item = new ShortVideoEntity();
        item.id = id;
        item.authorId = authorId;
        item.mediaAssetId = mediaAssetId;
        item.coverMediaId = coverMediaId;
        item.caption = caption;
        item.durationMs = durationMs;
        item.audience = audience.name();
        item.createdAt = now;
        return item;
    }

    /** Links the companion post. Called in the same transaction as {@link #publish}. */
    public void attachPost(UUID postId) {
        this.postId = postId;
    }

    /**
     * Mirrors the companion post's audience.
     *
     * <p>Called when the post's audience changes, so the immersive feed's index-side pre-filter cannot disagree
     * with the gate. The pre-filter is a candidate narrowing and the post's audience is the decision, but a
     * stale value here would keep a newly-narrowed video in the public candidate pool until something rewrote
     * it — and the candidate pool is what strangers are shown.
     */
    public void syncAudience(Audience audience) {
        this.audience = audience.name();
    }

    public void recordStart() {
        viewCount++;
    }

    public void recordCompletion() {
        completionCount++;
    }

    public void recordReplay() {
        replayCount++;
    }

    public void softDelete(Instant now) {
        if (deletedAt == null) {
            deletedAt = now;
        }
    }

    public boolean isDeleted() {
        return deletedAt != null;
    }

    public UUID getId() {
        return id;
    }

    public UUID getAuthorId() {
        return authorId;
    }

    /** The companion post. Never null for a row this code created — see the class comment. */
    public UUID getPostId() {
        return postId;
    }

    public UUID getMediaAssetId() {
        return mediaAssetId;
    }

    public UUID getCoverMediaId() {
        return coverMediaId;
    }

    public String getCaption() {
        return caption;
    }

    public int getDurationMs() {
        return durationMs;
    }

    public Audience getAudience() {
        return Audience.valueOf(audience);
    }

    public long getViewCount() {
        return viewCount;
    }

    public long getCompletionCount() {
        return completionCount;
    }

    public long getReplayCount() {
        return replayCount;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the caption. */
    @Override
    public String toString() {
        return "ShortVideoEntity[id=%s, author=%s, post=%s, durationMs=%d, audience=%s, deleted=%s]"
                .formatted(id, authorId, postId, durationMs, audience, deletedAt != null);
    }
}
