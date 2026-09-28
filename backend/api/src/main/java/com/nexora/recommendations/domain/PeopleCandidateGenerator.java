package com.nexora.recommendations.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.socialgraph.api.Invites;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Generates "people you may know" candidates.
 *
 * <h2>Three signals, in descending strength</h2>
 * <ol>
 *   <li><b>Friends of friends.</b> The strongest signal any social product has, and the only one that reliably
 *       corresponds to knowing somebody offline. Scored by how many friends are shared.</li>
 *   <li><b>Reciprocal follow gap.</b> Somebody follows the viewer and the viewer does not follow back. A strong
 *       signal precisely because it is asymmetric — the other person has already expressed interest.</li>
 *   <li><b>Shared community membership.</b> Weakest of the three, because a large community means very little. It
 *       is included because it is the only signal available for an account with no friends yet, which is exactly
 *       the account that most needs suggestions.</li>
 * </ol>
 *
 * <h2>What it deliberately does not use</h2>
 * <b>No contact-book matching</b>, and no phone or email lookup. Both exist in the product behind an explicit,
 * consented flow ({@code users:discovery:contacts}); using them here would make the consent decorative, because a
 * suggestion derived from an uploaded address book is indistinguishable from any other suggestion. This is the
 * single most common way a "people you may know" feature becomes a privacy incident.
 *
 * <p><b>No co-location and no shared-device signals.</b> Suggesting people who were recently in the same place is
 * effective and is also how a social product outs somebody. Not implemented, and named here so it is a decision
 * rather than an omission.
 */
@Component
public class PeopleCandidateGenerator {

    /**
     * How many of the viewer's friends are used to find friends-of-friends.
     *
     * <p>Bounded, because the second-degree graph grows multiplicatively: 200 friends with 200 friends each is
     * 40 000 candidates, and generation runs per account. The most-connected friends are not preferred — the graph
     * is walked in whatever order it comes back — because preferring them would systematically suggest the same
     * highly-connected people to everybody.
     */
    private static final int FRIEND_FANOUT = 150;

    /** Friends-of-friends fetched per friend. */
    private static final int SECOND_DEGREE_PER_FRIEND = 60;

    /** Followers considered for the reciprocal-follow signal. */
    private static final int FOLLOWER_SCAN = 200;

    /** Communities consulted for the shared-membership signal. */
    private static final int COMMUNITY_SCAN = 20;

    /** Members read per community. Small: a large community is a weak signal and a big read. */
    private static final int MEMBERS_PER_COMMUNITY = 100;

    // Weights. Deliberately far apart rather than tuned: the ordering between signals is the product decision and
    // the exact numbers are not, so wide gaps make the ordering robust to a future signal being added.
    private static final double WEIGHT_MUTUAL_FRIEND = 10.0;
    private static final double WEIGHT_FOLLOWS_YOU = 6.0;
    private static final double WEIGHT_SHARED_COMMUNITY = 1.5;
    /** Above every other signal: the one person a brand-new account demonstrably knows. */
    private static final double WEIGHT_INVITED_YOU = 50.0;

    private final SocialGraph socialGraph;
    private final CommunityAccess communities;
    private final Invites invites;

    public PeopleCandidateGenerator(SocialGraph socialGraph, CommunityAccess communities, Invites invites) {
        this.socialGraph = socialGraph;
        this.communities = communities;
        this.invites = invites;
    }

    /**
     * Scores candidate accounts for one viewer.
     *
     * <p>Excludes the viewer, everybody they already follow, everybody they are friends with, and everybody blocked
     * in either direction. The block exclusion is applied twice — once here and once by the read path's privacy gate
     * — because a recommendation is the one surface where a leak is <em>proactive</em>: a blocked account appearing
     * in a suggestion list is the product introducing somebody the viewer specifically got away from.
     *
     * @param suppressed candidates the viewer has dismissed or was recently shown
     * @return scored candidates, unsorted. Ranking and diversity are the caller's stages
     */
    @Transactional(readOnly = true)
    public List<Scored> generate(UUID viewerId, Collection<UUID> suppressed, int limit) {
        Map<UUID, Accumulator> scores = new HashMap<>();

        List<UUID> friends = socialGraph.friendIds(viewerId, FRIEND_FANOUT);
        Set<UUID> exclude = new LinkedHashSet<>(friends);
        exclude.add(viewerId);
        exclude.addAll(suppressed);
        exclude.addAll(socialGraph.activeFolloweeIdsByReach(viewerId, FRIEND_FANOUT * 2));

        // 1. Friends of friends.
        for (UUID friend : friends) {
            for (UUID candidate : socialGraph.friendIds(friend, SECOND_DEGREE_PER_FRIEND)) {
                if (exclude.contains(candidate)) {
                    continue;
                }
                scores.computeIfAbsent(candidate, id -> new Accumulator()).mutualFriends++;
            }
        }

        // 2. Reciprocal follow gap. `activeFollowerIds` is keyset-paged; one page is enough — this is a signal, not
        //    an inventory, and a viewer with a million followers does not need all of them considered.
        for (UUID follower : socialGraph.activeFollowerIds(viewerId, null, FOLLOWER_SCAN)) {
            if (exclude.contains(follower)) {
                continue;
            }
            scores.computeIfAbsent(follower, id -> new Accumulator()).followsViewer = true;
        }

        // 3. Shared community membership.
        for (UUID communityId : communities.membershipsOf(viewerId, COMMUNITY_SCAN)) {
            for (UUID member : communities.activeMemberIds(communityId, null, MEMBERS_PER_COMMUNITY)) {
                if (exclude.contains(member)) {
                    continue;
                }
                scores.computeIfAbsent(member, id -> new Accumulator()).sharedCommunities++;
            }
        }

        // 4. The inviter, for an account that joined through their link. Redemption already follows them (or asks
        //    to), so this only surfaces when there is no edge at all — the request was declined, or the follow was
        //    skipped — and only for a few weeks after joining. The port applies the block and opt-out checks.
        invites.inviterToSuggest(viewerId)
                .filter(inviterId -> !exclude.contains(inviterId))
                .ifPresent(inviterId -> scores.computeIfAbsent(inviterId, id -> new Accumulator()).invitedViewer = true);

        if (scores.isEmpty()) {
            return List.of();
        }

        // One batch call rather than a check per candidate. This is the query that makes the block exclusion
        // affordable, and without it the gate would be too expensive to apply at generation time — which is where
        // it matters most, because a cached candidate outlives the request that generated it.
        Set<UUID> blocked = socialGraph.blockedAmong(viewerId, scores.keySet());

        List<Scored> out = new ArrayList<>(Math.min(scores.size(), limit));
        scores.forEach((candidateId, accumulator) -> {
            if (blocked.contains(candidateId)) {
                return;
            }
            out.add(accumulator.toScored(candidateId));
        });
        return List.copyOf(out);
    }

    /** Accumulates the three signals for one candidate before they are combined into a score. */
    private static final class Accumulator {

        private int mutualFriends;
        private boolean followsViewer;
        private int sharedCommunities;
        private boolean invitedViewer;

        /**
         * Combines the signals, and picks the reason from the strongest one.
         *
         * <p>The reason is the strongest <em>present</em> signal rather than the largest contributor, which are
         * different when a candidate has one mutual friend and eight shared communities. "1 mutual friend" is a
         * better explanation than "8 shared communities" even when the latter contributed more score, because the
         * first is a fact the viewer can check and the second is noise.
         */
        Scored toScored(UUID candidateId) {
            // Diminishing returns on mutual friends: the difference between 1 and 3 matters and the difference
            // between 40 and 60 does not, and a linear term would let one extremely well-connected candidate
            // dominate every list.
            double score = WEIGHT_MUTUAL_FRIEND * Math.log1p(mutualFriends)
                    + (followsViewer ? WEIGHT_FOLLOWS_YOU : 0)
                    + WEIGHT_SHARED_COMMUNITY * Math.log1p(sharedCommunities)
                    + (invitedViewer ? WEIGHT_INVITED_YOU : 0);

            if (invitedViewer) {
                return new Scored(candidateId, score, RecommendationView.INVITED_YOU, null);
            }
            if (mutualFriends > 0) {
                return new Scored(candidateId, score, RecommendationView.MUTUAL_FRIENDS,
                        mutualFriends);
            }
            if (followsViewer) {
                return new Scored(candidateId, score, RecommendationView.FOLLOWS_YOU, null);
            }
            if (sharedCommunities > 0) {
                return new Scored(candidateId, score, RecommendationView.SHARED_COMMUNITIES,
                        sharedCommunities);
            }
            return new Scored(candidateId, score, RecommendationView.FALLBACK_POPULAR, null);
        }
    }

    /**
     * A scored candidate with its explanation.
     *
     * @param reasonDetail the number the reason needs, or null. Never a name — the client resolves those
     */
    public record Scored(UUID candidateId, double score, String reasonCode, Integer reasonDetail) {
    }
}
