package com.nexora.privacy.api;

/**
 * Who the <em>author</em> chose to show a specific item to.
 *
 * <p>Canonical values from {@code CANONICAL_DECISIONS.md} §6 — §4 is the module list, and this reference
 * said §4 until the sections moved. Exactly these six exist, and adding one requires changing that document
 * first.
 *
 * <p>Community posts did <em>not</em> add a seventh. An audience value replaces the tier check, so
 * {@code COMMUNITY} would have made a {@code PUBLIC} post inside a {@code RESTRICTED} community
 * world-readable. Container membership is an independent question and is answered by a separate stage in
 * {@code VisibilityEvaluator} carrying a {@link CommunityGate}. If the next container-shaped feature — pages,
 * events — tempts you here again, that is the reason it does not belong.
 *
 * <h2>Audience is not the same thing as a privacy setting</h2>
 * This is a per-item choice made at composition time: "this post goes to my friends". A
 * {@link PrivacyLevel} is a per-account standing rule: "in general, only friends can see my posts". The
 * visibility algorithm applies the audience first and the setting second, and <b>the narrower of the two
 * wins</b> — so tightening an account setting retroactively narrows old posts, while widening it never
 * widens a post the author chose to restrict.
 *
 * <p>That ordering is the one users actually expect, and getting it backwards is the classic
 * "I made my account private and my old public posts stayed public" failure.
 */
public enum Audience {

    /** Anyone, including signed-out readers and search engines (subject to the indexing setting). */
    PUBLIC,

    /** Accounts with an ACTIVE follow edge to the author. A pending follow does not qualify. */
    FOLLOWERS,

    /** Accepted mutual friendships. */
    FRIENDS,

    /** The author's close-friends list. Asymmetric: the author chose these people. */
    CLOSE_FRIENDS,

    /** Nobody but the author. Used for drafts, archives and self-notes. */
    PRIVATE,

    /**
     * An explicit per-item allow-list, stored in {@code posts_custom_audience_member}.
     *
     * <p>Evaluated by membership only. It never falls back to a broader audience if the list is empty —
     * an empty custom audience means nobody, which is the safe reading of an author who selected
     * "custom" and then chose no one.
     */
    CUSTOM;

    /** True when a signed-out reader can ever satisfy this audience. */
    public boolean reachableAnonymously() {
        return this == PUBLIC;
    }

    /**
     * How restrictive this audience is, for narrowest-wins comparison.
     *
     * <p>{@code CUSTOM} deliberately has no rank: an arbitrary allow-list is not comparable to a tier,
     * so it is resolved by membership and never by width. Returning a rank for it would invite a
     * comparison that has no correct answer.
     */
    public int breadth() {
        return switch (this) {
            case PUBLIC -> 5;
            case FOLLOWERS -> 4;
            case FRIENDS -> 3;
            case CLOSE_FRIENDS -> 2;
            case PRIVATE -> 0;
            case CUSTOM -> -1;
        };
    }

    public boolean isComparable() {
        return breadth() >= 0;
    }

    public static java.util.Optional<Audience> parse(String value) {
        if (value == null || value.isBlank()) {
            return java.util.Optional.empty();
        }
        try {
            return java.util.Optional.of(valueOf(value.trim().toUpperCase(java.util.Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return java.util.Optional.empty();
        }
    }
}
