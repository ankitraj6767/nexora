package com.nexora.posts.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

/**
 * The {@code posts} side of {@link PostFeedHydration}.
 *
 * <p>A thin delegate on purpose. The projection it calls applies the batch privacy gate, resolves author
 * summaries, entity spans and the viewer's own reaction, and drops anything the viewer may not see. A second
 * copy of that logic here would drift from the one every read endpoint uses, which is precisely the failure the
 * single-evaluator rule exists to prevent — and it would drift silently, because both copies would look
 * correct in isolation.
 *
 * <p>Kept as its own bean rather than folded into {@code PostAccessService} so that the reaction path
 * ({@code ReactionService → CommentReactableTarget → PostAccess}) never reaches {@code PostService}. That is
 * what keeps the bean graph acyclic; see {@link PostFeedHydration} for the full account.
 */
@Service
public class PostHydrationService implements PostFeedHydration {

    private final PostService posts;

    public PostHydrationService(PostService posts) {
        this.posts = posts;
    }

    @Override
    @Transactional(readOnly = true)
    public List<PostView> hydrate(NexoraPrincipal viewer, List<UUID> postIds) {
        return posts.hydrateOrdered(viewer, postIds);
    }
}
