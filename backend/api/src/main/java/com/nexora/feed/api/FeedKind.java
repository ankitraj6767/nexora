package com.nexora.feed.api;

/**
 * Which feed a caller is asking for.
 *
 * <p>Separate kinds rather than one feed with filters, because they answer different questions and a user
 * switching between them is expressing intent. {@code HOME} is "show me something good"; {@code FOLLOWING}
 * is "show me everything I asked for, in order" — and the second is only trustworthy if it is genuinely
 * unranked. A single ranked feed with a "chronological" toggle that still reorders is the thing people
 * complain about, correctly.
 */
public enum FeedKind {

    /**
     * Ranked, mixed sources. The default surface.
     *
     * <p>Subject to the followed-share floor: at least {@code nexora.feed.min-followed-share-percent} of a
     * page must come from accounts the viewer actually chose to follow or befriend. Without that floor a
     * ranking system drifts toward whatever maximises engagement, and the feed stops being the viewer's.
     */
    HOME,

    /** Strictly reverse-chronological, followed accounts only. No ranking, no injected recommendations. */
    FOLLOWING,

    /** Strictly reverse-chronological, accepted friends only. */
    FRIENDS
}
