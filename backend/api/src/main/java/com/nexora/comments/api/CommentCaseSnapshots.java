package com.nexora.comments.api;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * A reported comment, for the moderation case-content read. Not privacy-gated, for the reason
 * {@code posts.api.PostCaseSnapshots} gives; moderation gates the call. Do not call it from any other surface.
 */
public interface CommentCaseSnapshots {

    Optional<Snapshot> commentSnapshot(UUID commentId);

    record Snapshot(UUID commentId, UUID postId, UUID authorId, UUID parentCommentId, String body, String state,
                    Instant createdAt, Instant editedAt, Instant deletedAt,
                    @com.fasterxml.jackson.annotation.JsonIgnore UUID gifMediaId) {
        /** Retains the existing text-only fixture constructor. */
        public Snapshot(UUID commentId, UUID postId, UUID authorId, UUID parentCommentId, String body, String state,
                        Instant createdAt, Instant editedAt, Instant deletedAt) {
            this(commentId, postId, authorId, parentCommentId, body, state, createdAt, editedAt, deletedAt, null);
        }
        /** Never prints the body. */
        @Override
        public String toString() {
            return "CommentCaseSnapshot[%s]".formatted(commentId);
        }
    }
}
