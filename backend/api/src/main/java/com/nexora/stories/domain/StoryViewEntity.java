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

/**
 * That an account watched a story, once.
 *
 * <p>The primary key is {@code (story_id, viewer_id)}, so a second watch is an upsert rather than a second
 * row. That is a product decision expressed as a constraint: the author is being shown "who watched", not
 * "how many times each person watched", and a watch count per viewer would be a considerably more invasive
 * disclosure than the feature is asking for.
 *
 * <p>{@code completed} can go from false to true and never back. Somebody who skipped a story and later
 * watched it fully has watched it fully; downgrading on a subsequent partial view would make the flag
 * describe the most recent watch rather than the best one, which is not what the author is asking.
 */
@Entity
@Table(name = "stories_view")
@IdClass(StoryViewEntity.Key.class)
public class StoryViewEntity {

    @Id
    @Column(name = "story_id", nullable = false, updatable = false)
    private UUID storyId;

    @Id
    @Column(name = "viewer_id", nullable = false, updatable = false)
    private UUID viewerId;

    @Column(name = "completed", nullable = false)
    private boolean completed;

    @Column(name = "viewed_at", nullable = false)
    private Instant viewedAt;

    protected StoryViewEntity() {
        // JPA
    }

    public static StoryViewEntity of(UUID storyId, UUID viewerId, boolean completed, Instant now) {
        StoryViewEntity view = new StoryViewEntity();
        view.storyId = storyId;
        view.viewerId = viewerId;
        view.completed = completed;
        view.viewedAt = now;
        return view;
    }

    /** Upgrades an existing view. Never downgrades — see the class comment. */
    public void markCompleted() {
        this.completed = true;
    }

    public UUID getStoryId() {
        return storyId;
    }

    public UUID getViewerId() {
        return viewerId;
    }

    public boolean isCompleted() {
        return completed;
    }

    public Instant getViewedAt() {
        return viewedAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID storyId;
        private UUID viewerId;

        public Key() {
        }

        public Key(UUID storyId, UUID viewerId) {
            this.storyId = storyId;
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
            return Objects.equals(storyId, key.storyId) && Objects.equals(viewerId, key.viewerId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(storyId, viewerId);
        }
    }
}
