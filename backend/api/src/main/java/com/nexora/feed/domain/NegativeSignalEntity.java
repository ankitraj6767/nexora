package com.nexora.feed.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A viewer telling the feed they did not want something.
 *
 * <p>Stored, and acted on, because "not interested" that does nothing is the most corrosive kind of fake
 * button: the user believes they have taught the system something and the system has not listened. If this
 * table were write-only the honest UI would have no such control at all.
 *
 * <h2>Why this is not a mute</h2>
 * A mute is a durable statement about a relationship, lives in {@code socialgraph}, and never expires on its
 * own. These signals are about content, are weaker, and decay: "not interested" in one post should shade the
 * ranking for a while, not silence an author permanently. Keeping them in separate tables stops a
 * momentary tap from hardening into a relationship decision the user never made.
 *
 * <p>{@code HIDE_AUTHOR} is the exception in strength but not in kind — it is honoured as a hard filter in the
 * feed, and the UI should offer mute or block for anything more durable.
 */
@Entity
@Table(name = "feed_negative_signal")
public class NegativeSignalEntity {

    public enum Signal {
        /** Weakest. Shades ranking for the author and topic for a while. */
        NOT_INTERESTED,
        /** Removes this one post from this viewer's feeds permanently. */
        HIDE_POST,
        /** Removes this author from this viewer's feeds. Not a mute and not a block. */
        HIDE_AUTHOR,
        /** Removes a topic. Requires the topic classifier, which does not exist yet. */
        HIDE_TOPIC
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Enumerated(EnumType.STRING)
    @Column(name = "signal", nullable = false, length = 24, updatable = false)
    private Signal signal;

    @Column(name = "post_id", updatable = false)
    private UUID postId;

    @Column(name = "author_id", updatable = false)
    private UUID authorId;

    @Column(name = "topic_key", length = 48, updatable = false)
    private String topicKey;

    @Column(name = "feed_kind", length = 24, updatable = false)
    private String feedKind;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected NegativeSignalEntity() {
        // JPA
    }

    public NegativeSignalEntity(UUID id, UUID userId, Signal signal, UUID postId, UUID authorId,
                                String topicKey, String feedKind, Instant createdAt) {
        this.id = id;
        this.userId = userId;
        this.signal = signal;
        this.postId = postId;
        this.authorId = authorId;
        this.topicKey = topicKey;
        this.feedKind = feedKind;
        this.createdAt = createdAt;
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public Signal getSignal() {
        return signal;
    }

    public UUID getPostId() {
        return postId;
    }

    public UUID getAuthorId() {
        return authorId;
    }

    public String getTopicKey() {
        return topicKey;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
