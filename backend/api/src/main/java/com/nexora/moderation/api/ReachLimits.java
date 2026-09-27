package com.nexora.moderation.api;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;

/**
 * Which content is under an active {@code CONTENT_REACH_LIMIT} enforcement.
 *
 * <h2>What a reach limit means, and what it deliberately does not</h2>
 * The content stays up and stays readable by everybody who could read it before — its own page, its author's
 * profile, a link, a search for it. What changes is how far it <em>travels</em>:
 *
 * <ul>
 *   <li>in the ranked home feed it is strongly demoted (the feed ranker's safety term), so a follower still meets
 *       it but not at the top;</li>
 *   <li>on surfaces that exist to carry content to people who do not follow its author — discover, trending,
 *       recommendations — it is excluded outright, because every appearance there is reach and nothing else.</li>
 * </ul>
 *
 * <p>That split is why a reach limit is not a safety label. A label is read by the privacy gate and gates the
 * content for every viewer, including the author's followers; a reach limit must not. So it lives in its own table
 * and is read only by the surfaces that decide distribution.
 *
 * <h2>Fail closed</h2>
 * When this port cannot answer it reports every requested item as limited. For ranking that is a uniform demotion
 * of the page — harmless to order — and for discovery surfaces it means an empty page rather than a window in
 * which limited content is amplified to strangers.
 */
public interface ReachLimits {

    /**
     * The subset of {@code contentIds} under an active reach limit: not lifted, not reversed on appeal, not past
     * its expiry. One query for the whole set.
     */
    Set<UUID> limitedAmong(ContentSafety.ContentType contentType, Collection<UUID> contentIds);

    /**
     * Every actively limited item of one type, bounded, for aggregate surfaces that cannot ask per item — the
     * trending computation counts across all recent posts and needs the exclusion set up front.
     *
     * @param limit a bound; active reach limits are a moderation outcome and number in the hundreds, not millions
     */
    Set<UUID> activeLimited(ContentSafety.ContentType contentType, int limit);
}
