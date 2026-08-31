package com.nexora.recommendations.api;

import java.util.Set;

/**
 * What is being recommended. Mirrors {@code recommendations_candidate_domain_valid}.
 *
 * <h2>One enum, six pipelines</h2>
 * Each value has its own candidate generator, its own features and its own diversity rule, and they share only the
 * stages: generate, filter for safety, rank, diversify, record. Keeping them in one enum rather than six services
 * is what makes the shared stages actually shared — the safety filter in particular, which is the stage most
 * damaging to get wrong and the one most likely to be forgotten in a seventh pipeline somebody adds later.
 */
public enum RecommendationDomain {

    /** People you may know. Mutual friends, shared communities, reciprocal follows. */
    PEOPLE,

    /** Communities to join. Overlap with the communities you are already in. */
    COMMUNITIES,

    /**
     * Creators to follow.
     *
     * <p>Distinct from {@link #PEOPLE} because the two answer different questions and use different signals: a
     * person is suggested because you probably know them, and a creator because you probably want to read them.
     * Collapsing them produces a list that is bad at both.
     */
    CREATORS,

    /** Posts to read from accounts you do not follow. */
    POSTS,

    /** Short videos for the immersive feed. */
    SHORT_VIDEOS,

    /** Interest topics, used during onboarding and to explain the rest. */
    TOPICS;

    /** The values a client may ask for by name. A closed set, so an unknown value is a 400 rather than an empty list. */
    public static final Set<String> NAMES = Set.of(PEOPLE.name(), COMMUNITIES.name(),
            CREATORS.name(), POSTS.name(), SHORT_VIDEOS.name(), TOPICS.name());

    /**
     * How long a generated candidate set stays usable.
     *
     * <p>Per domain, because the underlying signal decays at different rates. A person you may know is still a
     * person you may know tomorrow; a short video candidate set from yesterday is stale, because the whole surface
     * is about what is new. Getting this uniform would mean either refreshing people far more often than the signal
     * changes, or serving day-old video candidates.
     */
    public java.time.Duration cacheTtl() {
        return switch (this) {
            case PEOPLE, COMMUNITIES, CREATORS -> java.time.Duration.ofHours(24);
            case POSTS -> java.time.Duration.ofHours(6);
            case SHORT_VIDEOS -> java.time.Duration.ofHours(1);
            case TOPICS -> java.time.Duration.ofDays(7);
        };
    }

    /**
     * The most entries from one author, host or owner that may appear in a single result.
     *
     * <p>The diversity rule, and it is per domain because the unit of repetition differs. Two posts from the same
     * author in a list of ten is tolerable; two suggestions to follow the same person is a bug. {@code TOPICS} has
     * no owner, so the cap does not apply and is expressed as the whole list.
     */
    public int maxPerOwner() {
        return switch (this) {
            case PEOPLE, COMMUNITIES, CREATORS -> 1;
            case POSTS, SHORT_VIDEOS -> 2;
            case TOPICS -> Integer.MAX_VALUE;
        };
    }
}
