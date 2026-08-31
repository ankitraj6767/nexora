package com.nexora.feed.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

import java.io.Serializable;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * One post in one viewer's materialised timeline.
 *
 * <p>The write half of the hybrid fan-out. An author below the follower threshold has each post copied into
 * every eligible follower's timeline; above the threshold the author goes in {@code feed_pull_author} instead
 * and is merged in at read time.
 *
 * <h2>author_id and post_created_at are deliberate copies</h2>
 * Both are denormalised from {@code posts_post}. That is not an oversight to be normalised away later: the
 * feed module owns this table and builds it from {@code PostCreated} events, so reading a page must not have
 * to join across a module boundary. The copy is also what makes the purge-on-block path fast — deleting every
 * row for an author is one index scan here, and would be a join there.
 *
 * <p>The trade is that an author who is blocked, suspended or deleted leaves stale rows until the purge runs.
 * That is safe because hydration re-applies the full privacy gate: a stale row produces a post that is simply
 * dropped from the page. The timeline is a candidate set, never an authorization decision.
 */
@Entity
@Table(name = "feed_timeline_entry")
@IdClass(TimelineEntryEntity.Key.class)
public class TimelineEntryEntity {

    /**
     * Why this post is in the timeline.
     *
     * <p>Aggregated into the feed-composition metric that enforces the followed-share floor. Without a
     * recorded reason that floor could not be measured, only asserted.
     */
    public enum Source {
        FOLLOW,
        FRIEND,
        COMMUNITY,
        REPOST,
        RECOMMENDED,
        /**
         * A post published by a page this viewer follows.
         *
         * <p>Distinct from {@link #FOLLOW} rather than folded into it, and not for tidiness. Two things read this
         * column and both would get the wrong answer from a shared value: the purge path removes rows by source
         * when a relationship ends, so unfollowing a page would either leave its posts in the timeline for ever or
         * take posts by still-followed accounts with them; and the followed-share floor is measured from this
         * column, so page posts counted as {@code FOLLOW} would inflate the measurement of a floor that exists to
         * be measured honestly.
         *
         * <p>Mirrors {@code feed_timeline_entry_source_valid} as widened by {@code V1022}.
         */
        PAGE
    }

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Id
    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    @Column(name = "author_id", nullable = false, updatable = false)
    private UUID authorId;

    @Column(name = "post_created_at", nullable = false, updatable = false)
    private Instant postCreatedAt;

    /** Null until a ranking pass scores it. Chronological reads never need it. */
    @Column(name = "score")
    private Float score;

    @Enumerated(EnumType.STRING)
    @Column(name = "source", nullable = false, length = 16, updatable = false)
    private Source source;

    @Column(name = "injected_at", nullable = false, updatable = false)
    private Instant injectedAt;

    /**
     * Cached engagement, for the ranker's engagement term.
     *
     * <p>{@code updatable = false} like everything else here, and refreshed by a targeted native
     * {@code UPDATE ... WHERE post_id = ?} in {@link com.nexora.feed.infrastructure.TimelineEntryRepository}
     * rather than through JPA. Not a style choice: the refresh has to touch every viewer's copy of one post,
     * and the entity-per-row route would load thousands of rows to change one integer on each. The write path
     * here never loads a row at all — fan-out is an {@code INSERT ... SELECT unnest}.
     *
     * <p>A cache of a cache: {@code posts_post.reaction_count} is itself reconciled against
     * {@code reactions_counter_shard} rather than trusted absolutely. That is acceptable because these two
     * fields feed <em>ranking</em>, where being seconds stale nudges an ordering. The counts a client renders
     * come from {@code PostView} during hydration, which reads the post row.
     */
    @Column(name = "reaction_count", nullable = false, updatable = false)
    private int reactionCount;

    @Column(name = "comment_count", nullable = false, updatable = false)
    private int commentCount;

    protected TimelineEntryEntity() {
        // JPA
    }

    public TimelineEntryEntity(UUID userId, UUID postId, UUID authorId, Instant postCreatedAt,
                               Source source, Instant injectedAt) {
        this.userId = userId;
        this.postId = postId;
        this.authorId = authorId;
        this.postCreatedAt = postCreatedAt;
        this.source = source;
        this.injectedAt = injectedAt;
    }

    public UUID getUserId() {
        return userId;
    }

    public UUID getPostId() {
        return postId;
    }

    public UUID getAuthorId() {
        return authorId;
    }

    public Instant getPostCreatedAt() {
        return postCreatedAt;
    }

    public Float getScore() {
        return score;
    }

    public Source getSource() {
        return source;
    }

    public Instant getInjectedAt() {
        return injectedAt;
    }

    public int getReactionCount() {
        return reactionCount;
    }

    public int getCommentCount() {
        return commentCount;
    }

    /** Composite key. The pair is the natural key, so a duplicate fan-out is a primary-key conflict. */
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
