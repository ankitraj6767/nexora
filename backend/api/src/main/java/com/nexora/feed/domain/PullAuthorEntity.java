package com.nexora.feed.domain;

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
 * A followed account large enough that its posts are fetched at read time instead of being fanned out.
 *
 * <p>The read half of the hybrid. When an author crosses {@code nexora.feed.fanout-threshold} followers,
 * copying each post into every follower's timeline stops being a background task and becomes an incident: a
 * million-follower account posting three times in a minute is three million writes competing with everything
 * else. Above the threshold the author is recorded here per follower, and {@code HOME} merges a bounded query
 * over these authors with the materialised rows.
 *
 * <p>Capped per viewer. Somebody following two thousand large accounts must not turn one feed request into a
 * two-thousand-way scan, so the list is truncated to the highest-reach authors — the ones whose absence would
 * actually be noticed.
 */
@Entity
@Table(name = "feed_pull_author")
@IdClass(PullAuthorEntity.Key.class)
public class PullAuthorEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Id
    @Column(name = "author_id", nullable = false, updatable = false)
    private UUID authorId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected PullAuthorEntity() {
        // JPA
    }

    public PullAuthorEntity(UUID userId, UUID authorId, Instant createdAt) {
        this.userId = userId;
        this.authorId = authorId;
        this.createdAt = createdAt;
    }

    public UUID getUserId() {
        return userId;
    }

    public UUID getAuthorId() {
        return authorId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public static class Key implements Serializable {

        private UUID userId;
        private UUID authorId;

        public Key() {
        }

        public Key(UUID userId, UUID authorId) {
            this.userId = userId;
            this.authorId = authorId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(userId, key.userId) && Objects.equals(authorId, key.authorId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(userId, authorId);
        }
    }
}
