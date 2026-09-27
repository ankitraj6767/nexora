package com.nexora.feed.domain;

import java.util.Set;

/**
 * The ranker's {@code userInterest} term: how much of a candidate's hashtags the viewer has said they care about.
 *
 * <h2>The formula</h2>
 * <pre>
 *   matched  = Σ over the post's distinct tags of: 1.0 if the viewer follows it,
 *                                                  0.5 if it is only implied by one of their interests
 *   interest = min(1, matched / min(2, |post tags|))
 * </pre>
 *
 * <ul>
 *   <li><b>Explicit beats implied.</b> Following {@code #cricket} is a statement about that tag; choosing the
 *       interest "cricket" is a statement about a topic that the tag is only defined to cover, so it counts half.
 *       A tag both followed and implied counts once, at the explicit weight.</li>
 *   <li><b>Normalised by the post, not the viewer.</b> Dividing by how many tags the viewer follows (a Jaccard
 *       index) would punish exactly the people who told us the most about themselves. Dividing by the post's own
 *       tag count measures how much <em>of this post</em> matches.</li>
 *   <li><b>Saturates at two.</b> The denominator is capped at two, so a post carrying ten tags is not diluted to
 *       nothing by one match — a single followed tag on a heavily tagged post still scores 0.5 — and two genuine
 *       matches reach the ceiling whatever else the post is tagged with. Stuffing a post with tags therefore buys
 *       nothing beyond the first two that match.</li>
 * </ul>
 *
 * <p>Pure and static, so {@link FeedRanker} stays a function of its arguments and this can be tested alone. The
 * inputs are loaded once per feed page by {@link FeedService} — one query for every candidate's tags — never per
 * candidate.
 */
public final class FeedInterest {

    static final double EXPLICIT = 1.0;
    static final double IMPLIED = 0.5;
    private static final int SATURATION = 2;

    private FeedInterest() {
    }

    /**
     * @param postTags the candidate's hashtags, lower-cased; null or empty scores zero
     * @param followed tags the viewer follows
     * @param implied  tags the viewer's chosen interests map to
     * @return 0..1
     */
    public static double overlap(Set<String> postTags, Set<String> followed, Set<String> implied) {
        if (postTags == null || postTags.isEmpty()) {
            return 0;
        }
        boolean noFollowed = followed == null || followed.isEmpty();
        boolean noImplied = implied == null || implied.isEmpty();
        if (noFollowed && noImplied) {
            return 0;
        }
        double matched = 0;
        for (String tag : postTags) {
            if (!noFollowed && followed.contains(tag)) {
                matched += EXPLICIT;
            } else if (!noImplied && implied.contains(tag)) {
                matched += IMPLIED;
            }
        }
        return Math.min(1.0, matched / Math.min(SATURATION, postTags.size()));
    }
}
