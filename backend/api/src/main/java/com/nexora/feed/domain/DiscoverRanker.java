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
 *   score      = velocity × (1 + INTEREST_BOOST × interest) × (1 + LANGUAGE_BOOST × readsLanguage)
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
 *   <li>{@code readsLanguage} (version 2, V1073) is 1 when the post's language is one of the viewer's content
 *       languages ({@code /users/me/preferences}), else 0. A <em>soft</em> preference, and deliberately so: it
 *       multiplies like interest, so it reorders posts that are already moving and cannot float a still one; a post
 *       in another language, or with no language recorded, keeps its full score and is never dropped; a viewer who
 *       listed no languages gets version 1's order exactly. Matching is on the primary subtag, so {@code hi}
 *       matches a post tagged {@code hi-IN}. Discover never shows a followed account's posts in the first place
 *       (they are in the viewer's other feeds), so the preference cannot hide a follow either.</li>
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
    public static final int VERSION = 2;

    static final double GRAVITY = 1.5;
    static final double INTEREST_BOOST = 1.0;
    /**
     * Half the interest boost: a stated reading language is a strong hint about what somebody can read, but a post
     * that is moving fast in another language is still worth discovering — the viewer may read more than they
     * listed, and some posts are mostly pictures.
     */
    static final double LANGUAGE_BOOST = 0.5;

    private DiscoverRanker() {
    }

    /** Higher ranks earlier. Deterministic for a fixed {@code now}. No language preference. */
    public static double score(int reactions, int comments, int shares, Instant createdAt, Instant now,
                               double interest) {
        return score(reactions, comments, shares, createdAt, now, interest, false);
    }

    /**
     * Higher ranks earlier. Deterministic for a fixed {@code now}.
     *
     * @param readsLanguage the post's language is one of the viewer's content languages
     */
    public static double score(int reactions, int comments, int shares, Instant createdAt, Instant now,
                               double interest, boolean readsLanguage) {
        double engagement = Math.max(0, reactions) + 2.0 * Math.max(0, comments) + 3.0 * Math.max(0, shares);
        double ageHours = createdAt == null || now == null
                ? 0
                : Math.max(0, Duration.between(createdAt, now).toSeconds() / 3600.0);
        double velocity = Math.log1p(engagement) / Math.pow(ageHours + 2, GRAVITY);
        double boundedInterest = Double.isFinite(interest) ? Math.max(0, Math.min(1, interest)) : 0;
        return velocity * (1 + INTEREST_BOOST * boundedInterest) * (readsLanguage ? 1 + LANGUAGE_BOOST : 1);
    }

    /**
     * Whether a post's language is one the viewer reads: its primary subtag is in {@code viewerLanguages}. False for
     * a post with no language, or a viewer with none listed.
     *
     * @param viewerLanguages ISO-639-1 primary subtags, lower case
     */
    public static boolean readsLanguage(String postLanguage, java.util.Set<String> viewerLanguages) {
        if (viewerLanguages == null || viewerLanguages.isEmpty()) {
            return false;
        }
        String primary = com.nexora.identity.api.ContentLanguages.primarySubtag(postLanguage);
        return primary != null && viewerLanguages.contains(primary);
    }
}
