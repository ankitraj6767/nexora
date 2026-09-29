package com.nexora.recommendations.api;

import java.util.UUID;

/**
 * One recommendation, with its reason.
 *
 * <h2>{@code reasonCode} is not decoration</h2>
 * A recommendation somebody cannot explain is one they cannot steer. The code is what lets a client render "2
 * mutual friends" or "popular in Design" next to the suggestion, and it is what makes a dismissal meaningful —
 * "not interested" against an unexplained suggestion teaches the system nothing, because there is no stated reason
 * to withdraw.
 *
 * <p>It is a stable machine code rather than a sentence, because the sentence is localised and the code is
 * branched on. {@code EXPLAINABLE_CODES} is the closed set a client must be able to render; an unrecognised code
 * must render as no explanation rather than as the raw string.
 *
 * @param candidateId what is being recommended — a user id, a community id, a post id, depending on the domain
 * @param score       the rank score. Exposed deliberately: without it a client cannot tell a strong suggestion
 *                    from a weak one, so it cannot decide whether to show the section at all. Not comparable
 *                    across domains
 * @param reasonDetail a small number the reason needs, such as the mutual-friend count. Null when the code needs
 *                     none. Never a name or a handle — those are resolved by the client from the candidate
 */
public record RecommendationView(
        UUID candidateId,
        RecommendationDomain domain,
        double score,
        String reasonCode,
        Integer reasonDetail
) {

    // ------------------------------------------------------------------ reason codes

    /** Mutual friends with the suggested account. {@code reasonDetail} carries how many. */
    public static final String MUTUAL_FRIENDS = "MUTUAL_FRIENDS";

    /** They follow the viewer and the viewer does not follow back. */
    public static final String FOLLOWS_YOU = "FOLLOWS_YOU";

    /** Shared membership of a community. {@code reasonDetail} carries how many. */
    public static final String SHARED_COMMUNITIES = "SHARED_COMMUNITIES";

    /** People the viewer follows are members. {@code reasonDetail} carries how many. */
    public static final String FRIENDS_ARE_MEMBERS = "FRIENDS_ARE_MEMBERS";

    /** Matches an interest the viewer stated during onboarding. */
    public static final String MATCHES_INTEREST = "MATCHES_INTEREST";

    /** Large and active in a category the viewer engages with. */
    public static final String POPULAR_IN_CATEGORY = "POPULAR_IN_CATEGORY";

    /** Engaged with by accounts the viewer follows. {@code reasonDetail} carries how many. */
    public static final String ENGAGED_BY_FOLLOWING = "ENGAGED_BY_FOLLOWING";

    /** Rising quickly right now. */
    public static final String TRENDING_NOW = "TRENDING_NOW";

    /**
     * Nothing better was available.
     *
     * <p>An explicit code rather than a null reason, and it earns its place: a client can choose not to render a
     * section made entirely of fallbacks, which is the difference between an empty Discover page and one full of
     * arbitrary suggestions. Honest about being a fallback, per brief §69.
     */
    public static final String FALLBACK_POPULAR = "FALLBACK_POPULAR";

    /** The viewer joined through this account's invite link, recently, and does not follow them. */
    public static final String INVITED_YOU = "INVITED_YOU";

    /**
     * A recommended post whose author is followed by accounts the viewer follows. {@code reasonDetail} carries how
     * many — counted only over follows whose own following list the viewer may see, so the number reveals nothing
     * those lists hide.
     */
    public static final String FOLLOWED_BY_FOLLOWING = "FOLLOWED_BY_FOLLOWING";

    /** A recommended post from a community the viewer is an active member of. */
    public static final String IN_YOUR_COMMUNITY = "IN_YOUR_COMMUNITY";

    /** The closed set. A client that receives anything else renders no explanation. */
    public static final java.util.Set<String> EXPLAINABLE_CODES = java.util.Set.of(
            MUTUAL_FRIENDS, FOLLOWS_YOU, SHARED_COMMUNITIES, FRIENDS_ARE_MEMBERS,
            MATCHES_INTEREST, POPULAR_IN_CATEGORY, ENGAGED_BY_FOLLOWING, TRENDING_NOW,
            FALLBACK_POPULAR, INVITED_YOU, FOLLOWED_BY_FOLLOWING, IN_YOUR_COMMUNITY);

    /** Whether this recommendation carries an explanation a client can render. */
    public boolean isExplainable() {
        return reasonCode != null && EXPLAINABLE_CODES.contains(reasonCode);
    }
}
