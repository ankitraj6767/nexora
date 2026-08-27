package com.nexora.posts.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * The {@code posts} side of {@link PostAccess}.
 *
 * <p>Uses the same {@link PostVisibility} gate as every read endpoint, so a module asking through this port
 * gets exactly the answer a direct read would have given.
 */
@Service
public class PostAccessService implements PostAccess {

    private final PostRepository posts;
    private final PostEntityRefRepository entities;
    private final PostVisibility visibility;

    public PostAccessService(PostRepository posts,
                             PostEntityRefRepository entities,
                             PostVisibility visibility) {
        this.posts = posts;
        this.entities = entities;
        this.visibility = visibility;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<PostFacts> resolveForActor(NexoraPrincipal actor, UUID postId) {
        return posts.findLive(postId)
                .filter(post -> visibility.decide(actor, post).isAllowed())
                .map(post -> new PostFacts(post.getId(), post.getAuthorId(), post.getReplySettings()));
    }

    @Override
    @Transactional
    public void adjustCommentCount(UUID postId, int delta) {
        posts.adjustCommentCount(postId, delta);
    }

    /**
     * Whether an account is named in a post's resolved mentions.
     *
     * <p>Backs the {@code MENTIONED} reply scope. Reads the stored spans rather than re-scanning the body,
     * because the spans already record which mentions actually resolved — a mention the target's settings
     * declined is unresolved, and it must not grant them reply access it was never allowed to grant.
     */
    @Override
    @Transactional(readOnly = true)
    public boolean isMentioned(UUID postId, UUID userId) {
        if (userId == null) {
            return false;
        }
        return entities.findByPostId(postId).stream()
                .anyMatch(span -> span.getKind() == PostEntityRef.Kind.MENTION
                        && userId.equals(span.getTargetUserId()));
    }
}
