package com.nexora.reactions.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Which posts an account itself reacted to recently. One caller: {@code recommendations}, which turns the viewer's
 * own engagement into hashtag interests for recommended posts (brief §48).
 *
 * <p>Own-account only by construction: the caller passes the session's viewer, never an id from a request, and the
 * answer is ids alone — no reaction type, no counts. It authorizes nothing either: the caller resolves the ids'
 * hashtags through {@code posts.api.PostCandidates#publicHashtagsOf}, which reads only public posts, so reacting to
 * a friends-only post never turns that post's content into a recommendation input.
 */
public interface ReactedPosts {

    /** The largest read one call makes, whatever the caller asks for. */
    int MAX_LIMIT = 200;

    /**
     * Post ids {@code actorId} reacted to at or after {@code since}, most recent first, distinct. Empty for a null
     * actor. Served by {@code reactions_reaction_actor_idx (actor_id, created_at DESC)}.
     */
    List<UUID> recentlyReactedPostIds(UUID actorId, Instant since, int limit);
}
