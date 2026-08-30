package com.nexora.stories.api;

/**
 * What a story is made of.
 *
 * <p>Mirrors {@code stories_story_kind_valid} exactly. The database is the authority: adding a value here
 * without the migration produces a constraint violation at insert, which is the right direction for that
 * mistake to fail.
 *
 * <p>{@code TEXT} exists as a first-class kind rather than as "a photo of some words" because a text story
 * has no media asset, so it needs no upload, no processing and no CDN round trip — which makes it the one
 * story kind that works on a bad connection. Treating it as an image would have made the cheapest thing in
 * the product depend on the most expensive pipeline in it.
 */
public enum StoryKind {

    PHOTO,
    VIDEO,
    TEXT;

    /** Whether this kind cannot exist without a media asset. */
    public boolean requiresMedia() {
        return this == PHOTO || this == VIDEO;
    }
}
