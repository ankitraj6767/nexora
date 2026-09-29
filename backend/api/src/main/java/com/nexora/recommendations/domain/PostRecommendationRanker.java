package com.nexora.recommendations.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.Set;

/**
 * Scores recommended-post candidates. A weighted formula over public facts, not a model.
 *
 * <h2>The formula</h2>
 * <pre>
 *   engagement = reactions + 2 × comments + 3 × shares
 *   velocity   = log1p(engagement + 1) / (ageHours + 2) ^ GRAVITY
 *   score      = velocity × sourceBoost × (1 + INTEREST_BOOST × interest)
 *                × (readsLanguage ? 1 + LANGUAGE_BOOST : 1)
 * </pre>
 * The velocity term is {@code DiscoverRanker}'s (feed), with one change: {@code engagement + 1}, so a post nobody
 * has engaged with yet still orders by freshness rather than scoring a flat zero — a post from somebody your
 * follows follow is worth showing before it has reactions, which is the point of personalised candidates. The
 * source boost is how the personalised sources outrank the global fallback without being able to float a stale
 * post: it multiplies, so age still dominates.
 *
 * <p>Reported as {@code rankingVersion} {@link #VERSION} on Discover pages it orders — the version after
 * {@code DiscoverRanker}'s 2, because both describe the same surface.
 */
public final class PostRecommendationRanker {

    /** The page's {@code rankingVersion} when this formula ordered it. */
    public static final int VERSION = 3;

    static final double GRAVITY = 1.5;
    static final double INTEREST_BOOST = 1.0;
    static final double LANGUAGE_BOOST = 0.5;

    /** Per-source base boosts. Far enough apart that the order between sources is the decision, not the numbers. */
    static final double BOOST_FOLLOWED_BY_FOLLOWING = 1.6;
    static final double BOOST_INTEREST = 1.5;
    static final double BOOST_COMMUNITY = 1.3;
    static final double BOOST_GLOBAL = 1.0;
    /** Added per extra source that also produced the post: agreement between signals is a signal. */
    static final double BOOST_PER_EXTRA_SOURCE = 0.1;

    /** Where a candidate came from. The order is the strength order, strongest first. */
    public enum Source {
        /** Authored by somebody the viewer's follows follow (friends-of-follows). */
        FOLLOWED_BY_FOLLOWING,
        /** Carries a hashtag the viewer follows or engaged with. */
        INTEREST,
        /** Posted in a community the viewer is an active member of. */
        COMMUNITY,
        /** Engaging right now across the whole public surface. The non-personalised fallback. */
        GLOBAL
    }

    private PostRecommendationRanker() {
    }

    /** Higher ranks earlier. Deterministic for a fixed {@code now}. */
    public static double score(int reactions, int comments, int shares, Instant createdAt, Instant now,
                               double sourceBoost, double interest, boolean readsLanguage) {
        double engagement = engagement(reactions, comments, shares);
        double ageHours = createdAt == null || now == null
                ? 0
                : Math.max(0, Duration.between(createdAt, now).toSeconds() / 3600.0);
        double velocity = Math.log1p(engagement + 1) / Math.pow(ageHours + 2, GRAVITY);
        double boundedInterest = Double.isFinite(interest) ? Math.max(0, Math.min(1, interest)) : 0;
        double boost = Double.isFinite(sourceBoost) && sourceBoost > 0 ? sourceBoost : BOOST_GLOBAL;
        return velocity * boost * (1 + INTEREST_BOOST * boundedInterest)
                * (readsLanguage ? 1 + LANGUAGE_BOOST : 1);
    }

    /** Reactions plus weighted comments and shares, never negative. */
    public static double engagement(int reactions, int comments, int shares) {
        return Math.max(0, reactions) + 2.0 * Math.max(0, comments) + 3.0 * Math.max(0, shares);
    }

    /**
     * The boost for a candidate produced by {@code sources}: the strongest source's base, a small log term for how
     * many of the viewer's follows follow the author, and a little for each extra source.
     *
     * @param followedByCount how many of the viewer's follows follow the author; 0 when not that source
     */
    public static double sourceBoost(Set<Source> sources, int followedByCount) {
        if (sources == null || sources.isEmpty()) {
            return BOOST_GLOBAL;
        }
        Source strongest = strongest(sources);
        double base = switch (strongest) {
            case FOLLOWED_BY_FOLLOWING -> BOOST_FOLLOWED_BY_FOLLOWING + 0.2 * Math.log1p(Math.max(0, followedByCount));
            case INTEREST -> BOOST_INTEREST;
            case COMMUNITY -> BOOST_COMMUNITY;
            case GLOBAL -> BOOST_GLOBAL;
        };
        return base + BOOST_PER_EXTRA_SOURCE * (sources.size() - 1);
    }

    /** The strongest of a non-empty set, by declaration order. */
    public static Source strongest(Set<Source> sources) {
        for (Source source : Source.values()) {
            if (sources.contains(source)) {
                return source;
            }
        }
        return Source.GLOBAL;
    }

    /** Share of the post's tags the viewer is interested in, 0–1. */
    public static double interestOverlap(Set<String> postTags, Set<String> interestTags) {
        if (postTags == null || postTags.isEmpty() || interestTags == null || interestTags.isEmpty()) {
            return 0;
        }
        long matched = postTags.stream().filter(interestTags::contains).count();
        return (double) matched / postTags.size();
    }
}
