package com.nexora.stories.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/** One story in one highlight. The primary key makes adding the same story twice a no-op. */
@Entity
@Table(name = "stories_highlight_item")
@IdClass(StoryHighlightItemEntity.Key.class)
public class StoryHighlightItemEntity {

    @Id
    @Column(name = "highlight_id", nullable = false, updatable = false)
    private UUID highlightId;

    @Id
    @Column(name = "story_id", nullable = false, updatable = false)
    private UUID storyId;

    @Column(name = "position", nullable = false)
    private int position;

    @Column(name = "added_at", nullable = false, updatable = false)
    private Instant addedAt;

    protected StoryHighlightItemEntity() {
        // JPA
    }

    public static StoryHighlightItemEntity of(UUID highlightId, UUID storyId, int position, Instant now) {
        StoryHighlightItemEntity item = new StoryHighlightItemEntity();
        item.highlightId = highlightId;
        item.storyId = storyId;
        item.position = position;
        item.addedAt = now;
        return item;
    }

    public void moveTo(int position) {
        this.position = position;
    }

    public UUID getHighlightId() {
        return highlightId;
    }

    public UUID getStoryId() {
        return storyId;
    }

    public int getPosition() {
        return position;
    }

    public Instant getAddedAt() {
        return addedAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID highlightId;
        private UUID storyId;

        public Key() {
        }

        public Key(UUID highlightId, UUID storyId) {
            this.highlightId = highlightId;
            this.storyId = storyId;
        }

        @Override
        public boolean equals(Object other) {
            return other instanceof Key key
                    && Objects.equals(highlightId, key.highlightId)
                    && Objects.equals(storyId, key.storyId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(highlightId, storyId);
        }
    }
}
