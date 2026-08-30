package com.nexora.stories.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.util.Set;
import java.util.UUID;

/**
 * One overlay on a story.
 *
 * <p>{@code payload} is held as a JSON string rather than a mapped object graph, and
 * {@link JdbcTypeCode}{@code (SqlTypes.JSON)} is required — a bare {@code String} resolves to
 * {@code varchar(255)} and fails Hibernate's schema validation against a {@code jsonb} column, which stops
 * the application booting rather than failing at the first insert. The same lesson is recorded on
 * {@code NotificationSettingEntity}; it applies even when the field is never written.
 *
 * <p>The service parses and validates the payload per kind before it gets here, so this class holds a string
 * and the shape lives in {@link StickerKind}. Storing it as a mapped hierarchy would freeze the sticker set
 * into the schema, and a sticker set changes with the design rather than with the data model.
 */
@Entity
@Table(name = "stories_sticker")
public class StoryStickerEntity {

    /**
     * The kinds {@code stories_sticker_kind_valid} permits.
     *
     * <p>An enum rather than a free string so an unrecognised kind is a validation error at the boundary
     * instead of a constraint violation, and so the set is enumerable by a test.
     */
    public enum StickerKind {
        /** Names an account. Produces a notification if the target's settings allow it. */
        MENTION,
        /** A tag, indexed the same way a post's hashtags are. */
        HASHTAG,
        /**
         * A story poll.
         *
         * <p>Stored in the payload rather than in {@code posts_poll}, because a story poll dies with the
         * story and a post poll outlives everything. Sharing the table would mean either a poll with no post
         * or a post-shaped row nobody can open.
         */
        POLL,
        /** A place name. Coarse by construction — the payload carries a name, never coordinates. */
        LOCATION,
        /** A clock or countdown. */
        TIME,
        /**
         * A music label, and nothing more.
         *
         * <p>No music licensing exists, so this renders as text and is never playable audio. The name says
         * so, in the schema and here, because a "music" sticker that a client decided to wire to a player
         * would be a licensing incident.
         */
        MUSIC_PLACEHOLDER;

        static final Set<String> NAMES = Set.of(
                MENTION.name(), HASHTAG.name(), POLL.name(), LOCATION.name(), TIME.name(),
                MUSIC_PLACEHOLDER.name());
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "story_id", nullable = false, updatable = false)
    private UUID storyId;

    @Column(name = "kind", nullable = false, length = 24, updatable = false)
    private String kind;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "payload", nullable = false, columnDefinition = "jsonb")
    private String payload;

    @Column(name = "position_x", nullable = false)
    private float positionX;

    @Column(name = "position_y", nullable = false)
    private float positionY;

    protected StoryStickerEntity() {
        // JPA
    }

    public static StoryStickerEntity of(UUID id, UUID storyId, StickerKind kind, String payloadJson,
                                        double positionX, double positionY) {
        StoryStickerEntity sticker = new StoryStickerEntity();
        sticker.id = id;
        sticker.storyId = storyId;
        sticker.kind = kind.name();
        sticker.payload = payloadJson == null || payloadJson.isBlank() ? "{}" : payloadJson;
        // Clamped rather than rejected. A position slightly outside the frame is a rounding artefact from a
        // drag gesture, and refusing the whole story over it would lose the author's work.
        sticker.positionX = (float) clamp(positionX);
        sticker.positionY = (float) clamp(positionY);
        return sticker;
    }

    private static double clamp(double value) {
        if (Double.isNaN(value)) {
            return 0.5;
        }
        return Math.max(0d, Math.min(1d, value));
    }

    public UUID getId() {
        return id;
    }

    public UUID getStoryId() {
        return storyId;
    }

    public StickerKind getKind() {
        return StickerKind.valueOf(kind);
    }

    public String getPayload() {
        return payload;
    }

    public double getPositionX() {
        return positionX;
    }

    public double getPositionY() {
        return positionY;
    }

    /** Never prints the payload; a mention sticker carries a handle. */
    @Override
    public String toString() {
        return "StoryStickerEntity[id=%s, story=%s, kind=%s]".formatted(id, storyId, kind);
    }
}
