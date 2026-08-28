package com.nexora.comments.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A comment has been published.
 *
 * <p>Consumed by {@code notifications} to tell the post author about a comment, the parent commenter about a
 * reply, and anybody mentioned. Three different notifications from one event, which is why the payload carries
 * all three recipients as ids rather than the consumer having to load the post and the parent comment.
 *
 * <h2>Held comments do not raise this</h2>
 * A comment awaiting the post author's approval is not published, so nothing is announced. Notifying on a held
 * comment would defeat hold-for-review entirely: the point is that the author decides whether it appears, and
 * a notification has already put it in front of them and everybody mentioned.
 *
 * @param commentId        the aggregate
 * @param postId           the post it is on
 * @param postAuthorId     who gets the {@code COMMENT} notification, unless they wrote the comment
 * @param authorId         who wrote the comment
 * @param parentAuthorId   who gets the {@code REPLY} notification; null for a top-level comment
 * @param mentionedUserIds resolved mentions, excluding the commenter
 * @param createdAt        the comment's own timestamp
 */
public record CommentCreated(
        UUID eventId,
        UUID commentId,
        UUID postId,
        UUID postAuthorId,
        UUID authorId,
        UUID parentAuthorId,
        List<UUID> mentionedUserIds,
        Instant createdAt,
        Instant occurredAt
) implements DomainEvent {

    public static final String TYPE = "comments.CommentCreated";

    @Override
    public String eventType() {
        return TYPE;
    }

    @Override
    public UUID aggregateId() {
        return commentId;
    }

    @Override
    public String aggregateType() {
        return "comment";
    }

    @Override
    public UUID actorId() {
        return authorId;
    }
}
