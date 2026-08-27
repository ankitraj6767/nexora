package com.nexora.posts.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.List;
import java.util.UUID;

/**
 * Turns an ordered list of post ids into rendered, privacy-gated views.
 *
 * <h2>Why this is a separate port from {@link PostAccess}</h2>
 * It was briefly a method on {@code PostAccess}, and that was wrong twice over.
 *
 * <p>Conceptually: {@code PostAccess} is documented as the three facts {@code comments} needs to decide
 * whether a reply is permitted, deliberately withholding everything else about a post. Bulk rendering is a
 * different question asked by a different consumer, and bundling them would mean {@code comments} depends on
 * an interface that grows every time a list surface needs something.
 *
 * <p>Mechanically, it also would not start. {@code PostAccessService} is reached by
 * {@code ReactionService → CommentReactableTarget}, and rendering a post needs the viewer's own reaction,
 * so the implementation had to depend on {@code PostService → ReactionService} — closing a bean cycle that
 * Spring refuses. Splitting the ports splits the graph: nothing on the reaction path touches this interface,
 * so hydration may depend on the full projection while {@code PostAccess} stays a leaf.
 *
 * <p>That is not an incidental fix. The cycle was the design telling us one interface was serving two
 * unrelated consumers.
 */
public interface PostFeedHydration {

    /**
     * Renders posts in the caller's order, applying the full privacy gate in batch.
     *
     * <p>Exists so {@code feed} can decide <em>which</em> posts and in <em>what order</em> without knowing how
     * one is stored or projected. The alternative — feed querying {@code posts_post} itself — would put a
     * second copy of the visibility gate in the codebase, and the entire privacy design rests on there being
     * exactly one.
     *
     * <p><b>The result may be shorter than {@code postIds}.</b> A post the viewer may not see, or one deleted
     * between ranking and hydration, is omitted rather than returned as a placeholder. Callers must treat a
     * short page as normal and must not infer end-of-feed from it; the cursor decides that.
     *
     * @param postIds in the order the caller wants them back. Preserved for those that survive the gate
     */
    List<PostView> hydrate(NexoraPrincipal viewer, List<UUID> postIds);
}
