package com.nexora.socialgraph.api;

import java.util.Collection;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The {@code socialgraph} module's read surface.
 *
 * <p>Every module that needs to know how two accounts are related asks here. Nothing outside
 * {@code socialgraph} queries {@code socialgraph_*} tables directly, which is what keeps the
 * bidirectional-block rule in one place instead of being re-derived (and eventually got wrong) at each
 * call site.
 */
public interface SocialGraph {

    /**
     * Resolves one pair.
     *
     * <p>Use this for a single-object read. For anything that renders a list, use
     * {@link #relationships} — calling this in a loop is the N+1 the batch loader exists to prevent, and
     * {@code QueryCountAssertion} will fail the build over it.
     */
    Relationship relationship(UUID viewerId, UUID targetId);

    /**
     * Resolves a whole page in a fixed number of queries.
     *
     * <p>Six queries — blocks, follows out, follows in, friendships, close-friend grants, restricts —
     * whatever the page size. Every id in {@code targetIds} appears in the result; ids with no
     * relationship map to {@link Relationship#none}, never to a missing key, so a caller cannot
     * accidentally treat "absent" as "permitted".
     */
    Map<UUID, Relationship> relationships(UUID viewerId, Collection<UUID> targetIds);

    /** True when either account has blocked the other. The cheapest possible gate. */
    boolean blockedEitherWay(UUID a, UUID b);

    /**
     * The subset of {@code candidateIds} that has a block in either direction with {@code viewerId}.
     *
     * <p>Used to strip a candidate set before ranking, so blocked authors never reach the scorer.
     */
    Set<UUID> blockedAmong(UUID viewerId, Collection<UUID> candidateIds);

    /** Follower and following counts, from the denormalised counter table. */
    Counts counts(UUID userId);

    /**
     * Number of the viewer's friends who are also friends of the target.
     *
     * <p>Capped internally, because the honest product answer is "12 mutual friends", never an exact
     * number in the thousands — and an uncapped count on a large graph is a slow query on a read path.
     */
    int mutualFriendCount(UUID viewerId, UUID targetId);

    /**
     * @param followers accounts following this one
     * @param following accounts this one follows
     * @param friends   accepted mutual friendships
     */
    record Counts(long followers, long following, long friends) {
        public static final Counts ZERO = new Counts(0, 0, 0);
    }
}
