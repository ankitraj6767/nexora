package com.nexora.privacy.api;

import com.nexora.socialgraph.api.Relationship;

/**
 * A standing account-level rule about who may do or see something.
 *
 * <p>Canonical values from {@code CANONICAL_DECISIONS.md} §4. Six values, and they are <b>not</b> the same
 * six as {@link Audience} — the difference is {@code FRIENDS_OF_FRIENDS}, which exists as a setting but
 * never as a per-post choice.
 *
 * <p>That asymmetry is deliberate. "Friends of friends may message me" is a sensible standing rule,
 * because the set is evaluated at the moment of the attempt. "This post is visible to friends of friends"
 * is not: the set would silently grow every time any friend added anyone, so a post's audience would
 * expand months after publication without the author doing anything. An audience must be knowable when it
 * is chosen.
 */
public enum PrivacyLevel {

    EVERYONE,
    FOLLOWERS,
    FRIENDS,
    FRIENDS_OF_FRIENDS,
    CLOSE_FRIENDS,
    NO_ONE;

    /**
     * Whether a relationship satisfies this level.
     *
     * <p>The <b>only</b> place this mapping exists. Every surface — profile reads, message permission,
     * tag permission, friend-list visibility — goes through here, so "what does FRIENDS mean" has one
     * answer rather than one per call site.
     *
     * <p>{@code FRIENDS_OF_FRIENDS} is satisfied by a direct friendship too. A rule that admitted a
     * friend-of-a-friend while excluding an actual friend would be nonsense, and the natural reading of
     * the phrase includes the inner circle.
     */
    public boolean satisfiedBy(Relationship relationship) {
        if (relationship == null) {
            return this == EVERYONE;
        }
        if (relationship.self()) {
            // The account holder is never gated by their own setting. Without this, NO_ONE would lock
            // a user out of their own profile.
            return true;
        }
        // A block short-circuits everything, but the evaluator has already handled it. Re-checking here
        // costs nothing and means a caller using this method directly cannot get it wrong.
        if (relationship.blocked()) {
            return false;
        }
        return switch (this) {
            case EVERYONE -> true;
            case FOLLOWERS -> relationship.viewerFollowsTarget();
            case FRIENDS -> relationship.friends();
            case FRIENDS_OF_FRIENDS -> relationship.friends() || relationship.friendOfFriend();
            case CLOSE_FRIENDS -> relationship.targetListsViewerAsCloseFriend();
            case NO_ONE -> false;
        };
    }

    /**
     * Whether evaluating this level needs a mutual-friend count.
     *
     * <p>Lets the evaluator pay for the intersection only when it is the deciding rule, rather than on
     * every read.
     */
    public boolean requiresMutualFriendCount() {
        return this == FRIENDS_OF_FRIENDS;
    }

    public boolean reachableAnonymously() {
        return this == EVERYONE;
    }

    /** How permissive, for narrowest-wins comparison against an {@link Audience}. */
    public int breadth() {
        return switch (this) {
            case EVERYONE -> 5;
            case FOLLOWERS -> 4;
            case FRIENDS_OF_FRIENDS -> 4;
            case FRIENDS -> 3;
            case CLOSE_FRIENDS -> 2;
            case NO_ONE -> 0;
        };
    }

    public static java.util.Optional<PrivacyLevel> parse(String value) {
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
