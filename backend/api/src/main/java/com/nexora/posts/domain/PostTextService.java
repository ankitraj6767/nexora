package com.nexora.posts.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostText;
import com.nexora.posts.infrastructure.PostRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * The {@code posts} side of {@link PostText}: the read gate, then the body.
 *
 * <p>The gate is {@link PostVisibility#decide}, the one every read endpoint uses, so anything that can be read
 * through here is exactly what {@code GET /posts/{id}} would have shown this reader — and nothing a block, an audience
 * or a removal withholds from them.
 */
@Service
public class PostTextService implements PostText {

    private final PostRepository posts;
    private final PostVisibility visibility;

    public PostTextService(PostRepository posts, PostVisibility visibility) {
        this.posts = posts;
        this.visibility = visibility;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ReadableText> readableBy(NexoraPrincipal reader, UUID postId) {
        if (postId == null) {
            return Optional.empty();
        }
        return posts.findLive(postId)
                .filter(post -> visibility.decide(reader, post).isAllowed())
                .map(post -> new ReadableText(post.getId(), post.getBody() == null ? "" : post.getBody(),
                        post.getLanguage(), post.getAudience().name()));
    }
}
