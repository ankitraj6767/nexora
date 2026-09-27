package com.nexora.posts.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Lets {@code reactions} resolve a post without depending on this module.
 *
 * <p>The dependency runs {@code posts → reactions.api}, never the other way. {@code reactions} serves five
 * target types and importing all of them would make it depend transitively on the whole application, which
 * is precisely how a modular monolith stops being modular.
 *
 * <p>Resolution goes through {@link PostVisibility}, the same gate the read endpoints use. Reacting to a
 * post the actor cannot see must be indistinguishable from reacting to one that does not exist — otherwise
 * the reaction endpoint becomes a cheap probe for the existence of friends-only content.
 */
@Component
public class PostReactableTarget implements ReactableTarget {

    private final PostRepository posts;
    private final PostVisibility visibility;

    public PostReactableTarget(PostRepository posts, PostVisibility visibility) {
        this.posts = posts;
        this.visibility = visibility;
    }

    @Override
    public ReactionTarget targetType() {
        return ReactionTarget.POST;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Resolved> resolveForActor(NexoraPrincipal actor, UUID targetId) {
        // Not while scheduled: it has not been posted, so there is nothing to react to yet.
        return posts.findLive(targetId)
                .filter(post -> !post.isScheduled())
                .filter(post -> visibility.decide(actor, post).isAllowed())
                .map(post -> new Resolved(post.getId(), post.getAuthorId()));
    }

    @Override
    @Transactional
    public void adjustCounter(UUID targetId, int delta) {
        posts.adjustReactionCount(targetId, delta);
    }
}
