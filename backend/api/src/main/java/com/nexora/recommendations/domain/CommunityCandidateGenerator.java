package com.nexora.recommendations.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Generates community suggestions.
 *
 * <h2>One signal, and it is the only honest one available</h2>
 * <b>Communities that people the viewer is connected to are in.</b> That is it. Two other signals were considered
 * and rejected:
 *
 * <ul>
 *   <li><b>Size.</b> Suggesting the largest communities is what {@code GET /communities} already does, and calling
 *       it a recommendation would be dishonest — it is the same list for everybody. It is used only as an explicit
 *       {@code FALLBACK_POPULAR}, so a client can choose not to render a section made entirely of fallbacks.</li>
 *   <li><b>Category overlap with stated interests.</b> Real and not yet possible: {@code communities_community.
 *       category} is a free string set by the community's owner, while {@code profiles_interest_topic.key} is a
 *       curated vocabulary. Matching them needs a mapping that does not exist, and matching them by string equality
 *       would work for "design" and fail for "Design", "UI/UX" and "product design" — producing a recommender that
 *       appears to consider interests and mostly does not.</li>
 * </ul>
 *
 * <h2>Private communities are never suggested</h2>
 * Enforced by {@link CommunityAccess#recommendableAmong} with the viewer's own id, through the same live
 * community ownership/read and distribution rules. A suggestion for a community whose existence is secret would be the
 * strongest possible disclosure: it would name it, unprompted, to somebody who was never told it exists.
 */
@Component
public class CommunityCandidateGenerator {

    /** Friends whose memberships are inspected. */
    private static final int FRIEND_SCAN = 150;

    /** Followees whose memberships are inspected, ordered by reach. */
    private static final int FOLLOWEE_SCAN = 150;

    /** Communities read per connection. */
    private static final int COMMUNITIES_PER_CONNECTION = 20;

    /** A friend's membership is a stronger signal than a followee's, because a friendship is mutual. */
    private static final double WEIGHT_FRIEND_MEMBER = 8.0;
    private static final double WEIGHT_FOLLOWEE_MEMBER = 3.0;

    private final SocialGraph socialGraph;
    private final CommunityAccess communities;

    public CommunityCandidateGenerator(SocialGraph socialGraph, CommunityAccess communities) {
        this.socialGraph = socialGraph;
        this.communities = communities;
    }

    /**
     * Scores communities for one viewer.
     *
     * <p>Excludes communities the viewer is already in, has dismissed, or cannot read. The readability check is the
     * expensive one and it is applied last, over the scored set, so it runs once per distinct candidate rather than
     * once per connection-membership pair.
     */
    @Transactional(readOnly = true)
    public List<PeopleCandidateGenerator.Scored> generate(UUID viewerId, Collection<UUID> suppressed,
                                                          int limit) {
        Set<UUID> exclude = new LinkedHashSet<>(communities.membershipsOf(viewerId, 200));
        exclude.addAll(suppressed);

        Map<UUID, Accumulator> scores = new HashMap<>();

        for (UUID friend : socialGraph.friendIds(viewerId, FRIEND_SCAN)) {
            for (UUID communityId : communities.membershipsOf(friend, COMMUNITIES_PER_CONNECTION)) {
                if (exclude.contains(communityId)) {
                    continue;
                }
                scores.computeIfAbsent(communityId, id -> new Accumulator()).friendMembers++;
            }
        }
        for (UUID followee : socialGraph.activeFolloweeIdsByReach(viewerId, FOLLOWEE_SCAN)) {
            for (UUID communityId : communities.membershipsOf(followee, COMMUNITIES_PER_CONNECTION)) {
                if (exclude.contains(communityId)) {
                    continue;
                }
                scores.computeIfAbsent(communityId, id -> new Accumulator()).followeeMembers++;
            }
        }

        if (scores.isEmpty()) {
            return List.of();
        }

        // Bound the ranked candidate window before the authoritative owning-module batch gate.
        var ranked = scores.entrySet().stream()
                .sorted((a, b) -> Double.compare(b.getValue().weight(), a.getValue().weight()))
                .limit((long) limit * 3).toList();
        Set<UUID> permitted = recommendableAmong(viewerId, ranked.stream().map(Map.Entry::getKey).toList());
        return ranked.stream().filter(entry -> permitted.contains(entry.getKey()))
                .limit(limit).map(entry -> entry.getValue().toScored(entry.getKey())).toList();
    }

    /** Current read gate for a bounded cached suggestion page, independent of generation time. */
    @Transactional(readOnly = true)
    public Set<UUID> recommendableAmong(UUID viewerId, Collection<UUID> candidateIds) {
        return communities.recommendableAmong(viewerId, candidateIds);
    }

    private static final class Accumulator {

        private int friendMembers;
        private int followeeMembers;

        double weight() {
            // Diminishing returns, so one community that half the viewer's graph is in does not crowd out
            // everything else.
            return WEIGHT_FRIEND_MEMBER * Math.log1p(friendMembers)
                    + WEIGHT_FOLLOWEE_MEMBER * Math.log1p(followeeMembers);
        }

        PeopleCandidateGenerator.Scored toScored(UUID communityId) {
            int connections = friendMembers + followeeMembers;
            return new PeopleCandidateGenerator.Scored(communityId, weight(),
                    connections > 0
                            ? RecommendationView.FRIENDS_ARE_MEMBERS
                            : RecommendationView.FALLBACK_POPULAR,
                    connections > 0 ? connections : null);
        }
    }
}
