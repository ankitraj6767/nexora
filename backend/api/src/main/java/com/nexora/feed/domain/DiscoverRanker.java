package com.nexora.feed.domain;

import java.time.Duration;
import java.time.Instant;

/**
 * Orders the discover feed: recent public posts from accounts the viewer does not follow.
 *
 * <h2>Why not {@link FeedRanker}</h2>
 * Half of {@code FeedRanker}'s budget is the relationship term, and every candidate here has, by construction, no
 * relationship with the viewer — the surface exists to show people they have not chosen. Scoring them with the home
 * ranker would rank on freshness and little else. What discovery wants instead is <em>engagement velocity</em>:
 * not how much a post has been engaged with, but how fast, relative to its age.
 *
 * <h2>The formula</h2>
 * <pre>
 *   engagement = reactions + 2 × comments + 3 × shares
 *   velocity   = log1p(engagement) / (ageHours + 2) ^ GRAVITY
 *   score      = velocity × (1 + INTEREST_BOOST × interest)
 * </pre>
 *
 * <ul>
 *   <li>Comments and shares weigh more than reactions for the reason {@code FeedRanker} gives: they cost more,
 *       so they say more. A share is the strongest discovery signal there is — somebody put their own name on
 *       it.</li>
 *   <li>{@code log1p} so a post with ten thousand reactions is not a hundred times more discoverable than one
 *       with a hundred; the gravity denominator is the familiar ranked-news shape, so a post has to keep earning
 *       engagement to stay near the top. The {@code +2} keeps a brand-new post from dividing by nearly zero.</li>
 *   <li>Interest multiplies rather than adds, so a matching tag lifts a post that is already moving and cannot
 *       float a post nobody is engaging with.</li>
 * </ul>
 *
 * <p>No safety term, because the caller does not rank anything that carries one: any moderation label and any
 * reach limit excludes a post from discover before this runs. A demotion is the wrong tool on a surface whose
 * only function is reach.
 */
public final class DiscoverRanker {

    /**
     * Reported as the page's {@code rankingVersion}, so a metric shift on discover can be attributed to a change
     * here. Independent of the home feed's weight-set version, because this formula does not read those weights.
     */
    public static final int VERSION = 1;

    static final double GRAVITY = 1.5;
    static final double INTEREST_BOOST = 1.0;

    private DiscoverRanker() {
    }

    /** Higher ranks earlier. Deterministic for a fixed {@code now}. */
    public static double score(int reactions, int comments, int shares, Instant createdAt, Instant now,
                               double interest) {
        double engagement = Math.max(0, reactions) + 2.0 * Math.max(0, comments) + 3.0 * Math.max(0, shares);
        double ageHours = createdAt == null || now == null
                ? 0
                : Math.max(0, Duration.between(createdAt, now).toSeconds() / 3600.0);
        double velocity = Math.log1p(engagement) / Math.pow(ageHours + 2, GRAVITY);
        double boundedInterest = Double.isFinite(interest) ? Math.max(0, Math.min(1, interest)) : 0;
        return velocity * (1 + INTEREST_BOOST * boundedInterest);
    }
}
