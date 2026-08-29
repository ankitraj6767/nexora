package com.nexora.posts.domain;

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
 * A saved post.
 *
 * <h2>Private, and that is the whole reason it is not a reaction</h2>
 * The table comment says it outright: <i>never surfaced to the post author</i>. Reacting is a public signal to
 * somebody else; bookmarking is a private note to yourself, and the two are separate actions precisely so that
 * saving something does not tell its author you were interested. Nothing in this module publishes an event for
 * a bookmark, nothing increments a counter on the post, and no projection of a post carries a count of them —
 * a "42 people saved this" field would undo the privacy by aggregation.
 *
 * <p>The one place a bookmark is visible to anybody but its owner is their own data export, which is correct
 * and is already wired ({@code PostAccountExport} ships {@code posts_bookmarks}).
 *
 * <h2>{@link #collection} is a free-text label, not a table</h2>
 * A folder-per-collection design needs create, rename, delete, merge and an empty state, and the product value
 * of all that over a nullable label is small. Null means the default collection, which is what almost every
 * bookmark is. Renaming a collection is therefore an update across the owner's rows rather than one row, which
 * is the cost of this choice and is bounded by how many things one person has saved.
 */
@Entity
@Table(name = "posts_bookmark")
@IdClass(BookmarkEntity.Key.class)
public class BookmarkEntity {

    /** Matches {@code posts_bookmark.collection}. */
    public static final int COLLECTION_MAX = 60;

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Id
    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    /** Null is the default collection. */
    @Column(name = "collection", length = COLLECTION_MAX)
    private String collection;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected BookmarkEntity() {
        // JPA
    }

    private BookmarkEntity(UUID userId, UUID postId, String collection, Instant createdAt) {
        this.userId = userId;
        this.postId = postId;
        this.collection = collection;
        this.createdAt = createdAt;
    }

    public static BookmarkEntity of(UUID userId, UUID postId, String collection, Instant now) {
        return new BookmarkEntity(userId, postId, collection, now);
    }

    /**
     * Re-files an existing bookmark under a different collection.
     *
     * <p>Deliberately does not move {@code createdAt}. The list is ordered by when something was saved, and
     * re-filing is not re-saving — moving the timestamp would jump an old bookmark to the top of the list for
     * no reason the owner would recognise.
     */
    public void refile(String newCollection) {
        this.collection = newCollection;
    }

    public UUID getUserId() {
        return userId;
    }

    public UUID getPostId() {
        return postId;
    }

    public String getCollection() {
        return collection;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the collection: it is user-supplied text. */
    @Override
    public String toString() {
        return "BookmarkEntity[userId=%s, postId=%s]".formatted(userId, postId);
    }

    /** Composite key. Matches {@code posts_bookmark_pkey (user_id, post_id)}. */
    public static class Key implements Serializable {

        private UUID userId;
        private UUID postId;

        public Key() {
        }

        public Key(UUID userId, UUID postId) {
            this.userId = userId;
            this.postId = postId;
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) {
                return true;
            }
            if (!(other instanceof Key key)) {
                return false;
            }
            return Objects.equals(userId, key.userId) && Objects.equals(postId, key.postId);
        }

        @Override
        public int hashCode() {
            return Objects.hash(userId, postId);
        }
    }
}
