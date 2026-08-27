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
     * @param postId        the resolved post
     * @param authorId      who wrote it. The comment path needs this both to address a notification and to
     *                      let the post author reply regardless of their own reply setting
     * @param replySettings the author's compose-time reply scope
     */
    record PostFacts(UUID postId, UUID authorId, PostEntity.ReplySettings replySettings) {
    }
}
