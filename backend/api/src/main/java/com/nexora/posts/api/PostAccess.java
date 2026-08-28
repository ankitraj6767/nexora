package com.nexora.posts.api;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.domain.PostEntity;

import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may know about a post.
 *
 * <p>{@code comments} needs three facts to decide whether a reply is permitted: does the post exist and is it
 * visible, who wrote it, and what reply scope did they choose. Everything else about a post — its body, its
 * media, its counters — is none of its business, and handing over the whole entity would let it grow a
 * dependency on fields that are free to change.
 */
public interface PostAccess {

    /**
     * Resolves a post for an actor, applying the full privacy gate.
     *
     * @return empty when the post is absent, deleted, or invisible to this actor. The three are deliberately
     *         indistinguishable, so a comment attempt cannot be used to probe for a friends-only post
     */
    Optional<PostFacts> resolveForActor(NexoraPrincipal actor, UUID postId);

    /**
     * Applies a delta to the post's comment counter.
     *
     * <p>Called by {@code comments} inside its own transaction. A targeted increment, so two concurrent
     * comments cannot both read the same count and both write count+1.
     */
    void adjustCommentCount(UUID postId, int delta);

    /**
     * Whether an account is named in the post's <b>resolved</b> mentions.
     *
     * <p>Part of the port because the {@code MENTIONED} reply scope cannot be evaluated without it, and the
     * alternative — {@code comments} downcasting the implementation to reach the method — would defeat the
     * point of having a port at all.
     *
     * <p>Resolved mentions only. A mention the target's privacy settings declined is stored unresolved, and it
     * must not grant reply access that the setting was specifically refusing.
     */
    boolean isMentioned(UUID postId, UUID userId);

    /**
     * The indexable facts about a post, read <b>without</b> a privacy gate.
     *
     * <p>Ungated deliberately, and safely, because the caller is the search indexer rather than a viewer.
     * The index is a candidate set: nothing reaches a person from it until {@code SearchService} has run the
     * real gate over the candidates. Gating here instead would be gating on behalf of "the indexer", which
     * is not an account and has no relationships, so every non-public post would be permanently unindexed
     * and therefore permanently unfindable by the people who <em>are</em> allowed to see it.
     *
     * <p>This is the reason {@code PostCreated} carries no body. The event says a post exists; a consumer
     * that needs the text asks for it here, which means an edited post is re-indexed with what it now says
     * rather than with what it said when the event was raised.
     *
     * @return empty when the post is absent or deleted. A deleted post must be <em>removed</em> from the
     *         index rather than left in it, so the caller needs to be able to tell those apart from a
     *         transient failure
     */
    Optional<PostSearchSnapshot> searchSnapshot(UUID postId);

    /**
     * @param postId        the resolved post
     * @param authorId      who wrote it. The comment path needs this both to address a notification and to
     *                      let the post author reply regardless of their own reply setting
     * @param replySettings the author's compose-time reply scope
     */
    record PostFacts(UUID postId, UUID authorId, PostEntity.ReplySettings replySettings) {
    }

    /**
     * What search needs to index one post.
     *
     * @param body        current plain text, which may have been edited since the event
     * @param audience    current audience, used as an index-side pre-filter only
     * @param hashtags    the resolved hashtag spans, lower-cased and without the leading {@code #}. Taken
     *                    from the stored spans rather than re-scanned from the body, so the index agrees
     *                    with what the post actually links to
     * @param engagement  reactions + comments, used as a small tie-breaking prior. Not a ranking signal in
     *                    its own right — see {@code SearchDocumentEntity#popularity}
     */
    record PostSearchSnapshot(
            UUID postId,
            UUID authorId,
            String body,
            String audience,
            UUID communityId,
            String language,
            java.util.List<String> hashtags,
            int engagement,
            java.time.Instant createdAt
    ) {
        /** Never prints the body: it is user content and this can reach a log line. */
        @Override
        public String toString() {
            return "PostSearchSnapshot[postId=%s, audience=%s, hashtags=%d]"
                    .formatted(postId, audience, hashtags == null ? 0 : hashtags.size());
        }
    }
}
