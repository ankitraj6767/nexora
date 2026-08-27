package com.nexora.comments.domain;

import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Lets {@code reactions} resolve a comment.
 *
 * <p>A comment is reactable only when both its post and the comment itself are visible. Checking the comment
 * alone would let someone react to a comment on a post they cannot see, which both leaks that the post exists
 * and puts a notification in front of its author from someone who should not be able to reach them.
 */
@Component
public class CommentReactableTarget implements ReactableTarget {

    private final CommentRepository comments;
    private final PostAccess postAccess;

    public CommentReactableTarget(CommentRepository comments, PostAccess postAccess) {
        this.comments = comments;
        this.postAccess = postAccess;
    }

    @Override
    public ReactionTarget targetType() {
        return ReactionTarget.COMMENT;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<Resolved> resolveForActor(NexoraPrincipal actor, UUID targetId) {
        UUID actorId = actor == null || actor.isAnonymous() ? null : actor.userId();

        return comments.findLive(targetId)
                // A held or hidden comment is visible only to its own author, and you cannot react to
                // your own held comment either — it is not public yet.
                .filter(comment -> comment.isPublished())
                .filter(comment -> postAccess.resolveForActor(actor, comment.getPostId()).isPresent())
                .map(comment -> new Resolved(comment.getId(), comment.getAuthorId()));
    }

    @Override
    @Transactional
    public void adjustCounter(UUID targetId, int delta) {
        // A targeted increment, not load-mutate-save: two concurrent reactions must not both read the same
        // count and both write count+1.
        comments.adjustReactionCount(targetId, delta);
    }
}
