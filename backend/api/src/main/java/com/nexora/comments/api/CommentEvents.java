package com.nexora.comments.api;

import com.nexora.platform.event.DomainEvent;

import java.time.Instant;
import java.util.UUID;

/**
 * Comment events beyond {@link CommentCreated}. Schema version 1, ids and flags only — never the body
 * ({@code EventPayloadPiiTest}).
 */
public final class CommentEvents {

    private CommentEvents() {
    }

    /**
     * A comment was soft-deleted by its author or by the post author.
     *
     * @param wasPublished whether it had been counted and announced. A consumer retracting a notification or a
     *                     derived count can skip a comment that was held or hidden, because it never produced one
     */
    public record CommentDeleted(
            UUID eventId,
            UUID commentId,
            UUID postId,
            UUID authorId,
            UUID deletedBy,
            boolean wasPublished,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "comments.CommentDeleted";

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
            return deletedBy;
        }
    }

    /**
     * A comment was held by the post author's hold-for-review or keyword controls.
     *
     * <p><b>Only</b> for those controls. A comment held because the post author restricts the commenter, or has
     * interaction limits covering them, raises nothing: the product promise of both controls is that the post author
     * is not pinged by that person either, and an event here is what a "you have a comment to review" notification
     * would be built on.
     */
    public record CommentHeldForReview(
            UUID eventId,
            UUID commentId,
            UUID postId,
            UUID postAuthorId,
            UUID authorId,
            Instant occurredAt
    ) implements DomainEvent {

        public static final String TYPE = "comments.CommentHeldForReview";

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
}
