package com.nexora.stories.domain;

import com.nexora.privacy.api.Audience;
import com.nexora.stories.api.StoryKind;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * One story.
 *
 * <h2>Expiry is stored absolute, never derived</h2>
 * {@code expires_at} is written once at creation as {@code createdAt + configured duration}. The obvious
 * alternative — comparing {@code createdAt} against the current configuration on every read — is wrong in a
 * way that only shows up after somebody changes the setting: shortening the duration would retroactively
 * expire stories people are mid-way through watching, and lengthening it would resurrect stories that had
 * already gone. Both are the same bug, which is that a story's lifetime is a promise made when it was posted.
 *
 * <h2>Four audiences, not six</h2>
 * {@code stories_story_audience_valid} permits {@code PUBLIC}, {@code FOLLOWERS}, {@code FRIENDS} and
 * {@code CLOSE_FRIENDS} and no others. {@code PRIVATE} and {@code CUSTOM} are absent on purpose:
 * {@code PRIVATE} is a story nobody can see, which is a note to self and not a story, and {@code CUSTOM}
 * needs a per-item member list that the story tray's grouped read cannot batch without a join per author.
 * {@link #audienceIsPermitted} rejects the other two before the constraint has to, so the failure is a field
 * error rather than a 500.
 */
@Entity
@Table(name = "stories_story")
public class StoryEntity {

    /** Matches {@code stories_story.text_body}. */
    public static final int TEXT_MAX = 500;

    /** Matches {@code stories_story.background}. */
    public static final int BACKGROUND_MAX = 32;

    /**
     * How long an expired story stays readable by its author before the media is archived.
     *
     * <p>Seven days, matching the schema comment. The window exists because "my story expired and I never
     * saved it" is the single most common regret about the format, and an author-only window costs nothing —
     * the row is already there.
     */
    public static final Duration AUTHOR_WINDOW = Duration.ofDays(7);

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "author_id", nullable = false, updatable = false)
    private UUID authorId;

    @Column(name = "kind", nullable = false, length = 16, updatable = false)
    private String kind;

    @Column(name = "media_asset_id")
    private UUID mediaAssetId;

    @Column(name = "text_body", length = TEXT_MAX)
    private String textBody;

    @Column(name = "background", length = BACKGROUND_MAX)
    private String background;

    @Column(name = "audience", nullable = false, length = 16)
    private String audience;

    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    @Column(name = "view_count", nullable = false)
    private int viewCount;

    /**
     * Denormalised reaction total, maintained by {@code StoryReactableTarget.adjustCounter}.
     *
     * <p>{@code reactions_counter_shard} stays authoritative; this is the cheap read that lets the projector
     * render a set of frames without summing shards per frame.
     *
     * <p>No setter, and no {@code adjust} method on this class. It is written only by
     * {@code StoryRepository.adjustReactionCount}, as a targeted {@code SET reaction_count = reaction_count + ?}
     * — because two people reacting at once must not both read the same value and both write it plus one.
     * Load-mutate-save would lose one of them, and would do so more often the more popular the story.
     */
    @Column(name = "reaction_count", nullable = false)
    private int reactionCount;

    @Column(name = "archived_at")
    private Instant archivedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "deleted_at")
    private Instant deletedAt;

    protected StoryEntity() {
        // JPA
    }

    /**
     * Builds a story.
     *
     * @param duration the configured story lifetime, resolved by the caller from
     *                 {@code NexoraProperties.Limits#storyDuration} so this class needs no configuration
     */
    public static StoryEntity create(UUID id,
                                     UUID authorId,
                                     StoryKind kind,
                                     UUID mediaAssetId,
                                     String textBody,
                                     String background,
                                     Audience audience,
                                     Duration duration,
                                     Instant now) {
        if (kind == null) {
            throw new IllegalArgumentException("A story needs a kind.");
        }
        if (kind.requiresMedia() && mediaAssetId == null) {
            throw new IllegalArgumentException("A %s story needs a media asset.".formatted(kind));
        }
        if (kind == StoryKind.TEXT && (textBody == null || textBody.isBlank())) {
            throw new IllegalArgumentException("A TEXT story needs a body.");
        }
        if (!audienceIsPermitted(audience)) {
            throw new IllegalArgumentException("A story cannot have audience " + audience);
        }

        StoryEntity story = new StoryEntity();
        story.id = id;
        story.authorId = authorId;
        story.kind = kind.name();
        story.mediaAssetId = mediaAssetId;
        story.textBody = textBody;
        story.background = background;
        story.audience = audience.name();
        // Match PostgreSQL's persisted microsecond precision for the immediate receipt. Round each raw
        // timestamp independently so a fractional configured lifetime keeps its existing durable expiry.
        story.createdAt = persistedTimestamp(now);
        story.expiresAt = persistedTimestamp(now.plus(duration));
        story.viewCount = 0;
        return story;
    }

    private static Instant persistedTimestamp(Instant time) {
        return time.plusNanos(500).truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    }

    /**
     * Whether a story may carry this audience.
     *
     * <p>Public and static so the service can reject before constructing, and so a test can enumerate the
     * whole {@link Audience} set against it rather than trusting a comment.
     */
    public static boolean audienceIsPermitted(Audience audience) {
        return audience == Audience.PUBLIC
                || audience == Audience.FOLLOWERS
                || audience == Audience.FRIENDS
                || audience == Audience.CLOSE_FRIENDS;
    }

    // ------------------------------------------------------------------ behaviour

    /** Marks it gone. Soft, so the appeal window has something to restore. */
    public void softDelete(Instant now) {
        if (deletedAt == null) {
            deletedAt = now;
        }
    }

    /**
     * Closes the author-only window and releases the media.
     *
     * <p>Idempotent: a second call is a no-op, which matters because the worker that calls it is
     * at-least-once.
     */
    public void archive(Instant now) {
        if (archivedAt == null) {
            archivedAt = now;
        }
    }

    /**
     * Sets the view count from a counted total.
     *
     * <p>SET rather than increment, and the difference is load-bearing: the view path is idempotent (a
     * second view by the same account is not a second view), so an increment would drift upward every time a
     * client retried. The count is recomputed from {@code stories_view}, which is the only thing that knows
     * the truth.
     */
    public void setViewCount(int counted) {
        this.viewCount = Math.max(0, counted);
    }

    // ------------------------------------------------------------------ questions

    public boolean isDeleted() {
        return deletedAt != null;
    }

    /** Whether the story has passed its expiry. Not the same as archived — expiry comes first. */
    public boolean hasExpired(Instant now) {
        return expiresAt.isBefore(now);
    }

    /**
     * Whether anyone other than the author may still read it.
     *
     * <p>The author keeps reading their own story after expiry, which is what the archive surface is; that
     * short-circuit lives in the visibility evaluator's author stage rather than here, so this method is
     * only ever asked about a non-author.
     */
    public boolean isLiveFor(Instant now) {
        return !isDeleted() && !hasExpired(now);
    }

    public boolean isArchived() {
        return archivedAt != null;
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getAuthorId() {
        return authorId;
    }

    public StoryKind getKind() {
        return StoryKind.valueOf(kind);
    }

    public UUID getMediaAssetId() {
        return mediaAssetId;
    }

    public String getTextBody() {
        return textBody;
    }

    public String getBackground() {
        return background;
    }

    public Audience getAudience() {
        return Audience.valueOf(audience);
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public int getViewCount() {
        return viewCount;
    }

    public int getReactionCount() {
        return reactionCount;
    }

    public Instant getArchivedAt() {
        return archivedAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDeletedAt() {
        return deletedAt;
    }

    /** Never prints the body. A story's text is the whole of its content. */
    @Override
    public String toString() {
        return "StoryEntity[id=%s, author=%s, kind=%s, audience=%s, expiresAt=%s, deleted=%s]"
                .formatted(id, authorId, kind, audience, expiresAt, deletedAt != null);
    }
}
