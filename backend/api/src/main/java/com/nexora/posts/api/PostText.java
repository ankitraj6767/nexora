package com.nexora.posts.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.Optional;
import java.util.UUID;

/**
 * A post's text, as one reader is entitled to see it.
 *
 * <p>For a module that has to do something with the words themselves on a reader's behalf — machine translation
 * ({@code translation}) is the one caller. {@link PostAccess#resolveForActor} deliberately carries no body, and
 * {@link PostAccess#searchSnapshot} carries one without a gate because its caller is the indexer; neither fits a
 * reader asking to have a post translated. This is the gated read: the same {@code PostVisibility} decision every
 * read endpoint runs (audience, blocks, custom audience, safety labels, community and approval gates, archive and
 * schedule), then the body.
 */
public interface PostText {

    /**
     * @return empty when the post is absent, deleted, or invisible to this reader — indistinguishable on purpose
     */
    Optional<ReadableText> readableBy(NexoraPrincipal reader, UUID postId);

    /**
     * @param body      current plain text, possibly empty for a media-only post
     * @param language  the post's stored language tag, or null when the composer did not say
     * @param audience  the post's current {@code privacy.api.Audience} name, so a caller can treat {@code PRIVATE}
     *                  and {@code CUSTOM} text more conservatively
     */
    record ReadableText(UUID postId, String body, String language, String audience) {
        /** Never prints the body: it is user content and this can reach a log line. */
        @Override
        public String toString() {
            return "ReadableText[postId=%s, audience=%s, chars=%d]"
                    .formatted(postId, audience, body == null ? 0 : body.length());
        }
    }
}
