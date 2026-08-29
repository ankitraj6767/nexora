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
 * One post this viewer has actually been shown.
 *
 * <h2>Why "shown" and not "read"</h2>
 * The client reports what it rendered into the viewport. That is a weaker claim than "the person read it" and
 * the weaker claim is the right one to store: inferring attention from a scroll position is guesswork, and a
 * marker that pretended to mean attention would justify decisions it cannot support. Its only use is the
 * ranker's repetition penalty, which needs exactly this — "you have already had a chance to see this".
 *
 * <h2>It deprioritises. It never suppresses</h2>
 * A seen post takes a fixed penalty and can still appear, which is deliberate and is the behaviour
 * {@code FeedRanker.repetition} documents: a feed that removed everything you had scrolled past would show you
 * an empty page the moment you refreshed, and a person who half-read something and came back to find it gone
 * has lost it. Suppression is what {@code feed_negative_signal}'s {@code HIDE_POST} is for, and that is a
 * choice the person made rather than one inferred from their scrolling.
 *
 * <h2>Retained seven days, and the retention is the privacy control</h2>
 * This table is a record of what somebody looked at, which is among the more sensitive things a social product
 * holds — a long history of it supports inferences nobody asked for. Seven days is long enough for the
 * repetition penalty to be useful, after which the signal is worthless anyway, and
 * {@code FeedMaintenanceWorker} deletes it. There is no archive.
 *
 * <p>There is deliberately no {@code feed_kind} column, unlike {@code feed_negative_signal}. Having seen a
 * post in the following feed is having seen it; showing it again at the top of home because it was a different
 * surface is the behaviour the penalty exists to prevent.
 */
@Entity
@Table(name = "feed_seen_marker")
@IdClass(SeenMarkerEntity.Key.class)
public class SeenMarkerEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Id
    @Column(name = "post_id", nullable = false, updatable = false)
    private UUID postId;

    /**
     * When it was first shown, not most recently.
     *
     * <p>The upsert keeps the original: {@code seen_at} drives retention, and refreshing it on every re-report
     * would let a client keep one marker alive indefinitely by re-reporting the same post — turning a
     * seven-day retention into an unbounded one without anybody changing the retention.
     */
    @Column(name = "seen_at", nullable = false, updatable = false)
    private Instant seenAt;

    protected SeenMarkerEntity() {
        // JPA
    }

    public SeenMarkerEntity(UUID userId, UUID postId, Instant seenAt) {
        this.userId = userId;
        this.postId = postId;
        this.seenAt = seenAt;
    }

    public UUID getUserId() {
        return userId;
    }

    public UUID getPostId() {
        return postId;
    }

    public Instant getSeenAt() {
        return seenAt;
    }

    /** Composite key, so a re-report is a primary-key conflict rather than a second row. */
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
