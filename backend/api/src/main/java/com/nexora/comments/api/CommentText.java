package com.nexora.comments.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.Optional;
import java.util.UUID;

/**
 * A comment's text, as one reader is entitled to see it.
 *
 * <p>{@link CommentAccess} carries no body on purpose — its callers open cases, and the text belongs in their own
 * evidence snapshot. Machine translation ({@code translation}) is different: the reader is asking for the words they
 * are already looking at, in another language. So this is a separate, equally gated port: the composite gate of
 * {@link CommentAccess#resolveForReader} (live, the post's audience and blocks, the comment's own held/hidden state,
 * the moderation label) first, and only then the body.
 */
public interface CommentText {

    /**
     * @return empty when the comment is absent, deleted, invisible to this reader, on a post they cannot see, or
     *         withheld by a safety label — indistinguishable on purpose
     */
    Optional<ReadableText> readableBy(NexoraPrincipal reader, UUID commentId);

    /** @param postId the post the comment sits under, for callers that need the post's language or audience */
    record ReadableText(UUID commentId, UUID postId, String body) {
        /** Never prints the body: it is user content and this can reach a log line. */
        @Override
        public String toString() {
            return "ReadableText[commentId=%s, chars=%d]".formatted(commentId, body == null ? 0 : body.length());
        }
    }
}
