package com.nexora.reactions.api;

import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The {@code reactions} module's read surface for "what did this viewer react with".
 *
 * <h2>Why this exists</h2>
 * Until it did, {@code reactions} published <b>no api port at all</b> — only {@link ReactableTarget}, which runs
 * the other way (content modules implement it so {@code reactions} can ask them about a target). So every module
 * that needed to render "you reacted" imported {@code reactions.domain.ReactionService} directly, and
 * {@code ModuleBoundaryArchTest} carried three of those as acknowledged debt under the note "a domain service as
 * a collaborator; {@code reactions} publishes no api port at all".
 *
 * <p>That is the debt this pays down, and the reason it was worth paying rather than adding a fourth line: a
 * {@code domain} import hands the caller the whole write path. {@code PostService} needed one batched read and
 * received {@code react}, {@code unreact}, {@code actors} and the counter internals along with it — so nothing
 * prevented a content module from mutating another module's aggregate, and the only thing keeping that from
 * happening was that nobody had yet.
 *
 * <h2>Batch only, deliberately</h2>
 * There is no single-target form. Every caller is rendering a page — a feed, a comment thread, a conversation
 * history, a story set — and a per-item form is the N+1 that {@code QueryCountAssertion} exists to fail the build
 * over. A caller with exactly one item passes a set of one, which costs the same query.
 */
public interface ViewerReactions {

    /**
     * The viewer's own reaction key for each target they have reacted to.
     *
     * <p>One query for the whole set.
     *
     * @param actorId   the viewer. {@code null} yields an empty map rather than throwing, because an anonymous
     *                  reader is an ordinary case on every surface that calls this and the alternative is the
     *                  same null check written at each of them
     * @param targetIds the page being rendered
     * @return only the targets this viewer has reacted to. An absent key means "no reaction", which is the
     *         common case and is cheaper to represent by omission than by a map full of nulls — the same
     *         convention {@code ContentSafety.labelsFor} follows
     */
    Map<UUID, String> ownReactionsAmong(UUID actorId, ReactionTarget targetType, Set<UUID> targetIds);
}
