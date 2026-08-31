package com.nexora.pages.domain;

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
 * That an account follows a page.
 *
 * <h2>Not a {@code socialgraph_follow} row, and that is deliberate</h2>
 * A page follow looks like a user follow and behaves differently in three ways that matter: it is never mutual,
 * it never needs approval, and it produces no friend-shaped relationship. Putting it in
 * {@code socialgraph_follow} would mean every query in that module — mutual-follow checks, follower counts,
 * fan-out target resolution — had to learn that some of its rows point at things that are not accounts.
 *
 * <p>The cost is that a page's followers do not appear in the graph's counters, which is correct: "1.2k
 * followers" on a page is the page's number, not its owner's.
 */
@Entity
@Table(name = "pages_follower")
@IdClass(PageFollowerEntity.Key.class)
public class PageFollowerEntity {

    @Id
    @Column(name = "page_id", nullable = false, updatable = false)
    private UUID pageId;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected PageFollowerEntity() {
        // JPA
    }

    public static PageFollowerEntity of(UUID pageId, UUID userId, Instant now) {
        PageFollowerEntity entity = new PageFollowerEntity();
        entity.pageId = pageId;
        entity.userId = userId;
        entity.createdAt = now;
        return entity;
    }

    public UUID getPageId() {
        return pageId;
    }

    public UUID getUserId() {
        return userId;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Composite key. */
    public static class Key implements Serializable {

        private UUID pageId;
        private UUID userId;

        public Key() {
        }

        public Key(UUID pageId, UUID userId) {
            this.pageId = pageId;
            this.userId = userId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(pageId, key.pageId) && Objects.equals(userId, key.userId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(pageId, userId);
        }
    }
}
