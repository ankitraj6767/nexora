package com.nexora.stories.domain;

import com.nexora.privacy.api.Audience;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A story highlight: a named, ordered collection of the owner's stories that outlives their expiry.
 *
 * <p>Holds no copy of anything. Its items point at {@code stories_story} rows, and every read re-gates each item
 * — see {@link StoryVisibility#visibleInHighlight}. So a story deleted after being highlighted disappears from
 * the highlight without anything here changing, and a block placed after a story was highlighted takes effect
 * on the next read.
 */
@Entity
@Table(name = "stories_highlight")
public class StoryHighlightEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "owner_id", nullable = false, updatable = false)
    private UUID ownerId;

    @Column(name = "title", nullable = false, length = StoryHighlightRules.TITLE_MAX)
    private String title;

    @Column(name = "cover_story_id")
    private UUID coverStoryId;

    @Column(name = "position", nullable = false)
    private int position;

    @Column(name = "audience", nullable = false, length = 16)
    private String audience;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Maintained by the {@code stories_highlight_touch} trigger; written here only at creation. */
    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected StoryHighlightEntity() {
        // JPA
    }

    public static StoryHighlightEntity create(UUID id, UUID ownerId, String title, Audience audience,
                                              UUID coverStoryId, int position, Instant now) {
        StoryHighlightEntity highlight = new StoryHighlightEntity();
        highlight.id = id;
        highlight.ownerId = ownerId;
        highlight.title = title;
        highlight.audience = audience.name();
        highlight.coverStoryId = coverStoryId;
        highlight.position = position;
        highlight.createdAt = now;
        highlight.updatedAt = now;
        return highlight;
    }

    public void rename(String title, Instant now) {
        this.title = title;
        this.updatedAt = now;
    }

    public void changeAudience(Audience audience, Instant now) {
        this.audience = audience.name();
        this.updatedAt = now;
    }

    /** Null clears the choice; the first visible item is the cover then. */
    public void chooseCover(UUID storyId, Instant now) {
        this.coverStoryId = storyId;
        this.updatedAt = now;
    }

    public void moveTo(int position) {
        this.position = position;
    }

    public UUID getId() {
        return id;
    }

    public UUID getOwnerId() {
        return ownerId;
    }

    public String getTitle() {
        return title;
    }

    public UUID getCoverStoryId() {
        return coverStoryId;
    }

    public int getPosition() {
        return position;
    }

    public Audience getAudience() {
        return Audience.valueOf(audience);
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    /** Never prints the title; it is the owner's words. */
    @Override
    public String toString() {
        return "StoryHighlightEntity[id=%s, owner=%s, position=%d, audience=%s]"
                .formatted(id, ownerId, position, audience);
    }
}
