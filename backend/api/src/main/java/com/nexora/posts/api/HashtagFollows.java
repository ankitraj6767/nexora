package com.nexora.posts.api;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;

/**
 * Which hashtags an account follows, for the surfaces that personalise or annotate by it.
 *
 * <p>Read-only. Following and unfollowing happen through {@code posts}' own endpoints; a module that could write
 * here could follow tags on somebody's behalf.
 */
public interface HashtagFollows {

    /**
     * The account's followed tags, most recently followed first, excluding tags T&amp;S has since blocked.
     *
     * @param limit a bound, because a ranker reads this on every page
     */
    Set<String> followedTags(UUID userId, int limit);

    /** Which of {@code tags} the account follows. One query. Empty for a null account. */
    Set<String> followedAmong(UUID userId, Collection<String> tags);

    /** Normalises a client-supplied tag the way post text is scanned, or null when it is not a valid hashtag. */
    static String normalise(String raw) {
        if (raw == null) {
            return null;
        }
        String stripped = raw.strip();
        if (stripped.startsWith("#")) {
            stripped = stripped.substring(1);
        }
        if (stripped.isEmpty() || stripped.length() > 100) {
            return null;
        }
        java.util.List<String> scanned = com.nexora.platform.text.LinearScanner.hashtags("#" + stripped);
        if (scanned.size() != 1) {
            return null;
        }
        String tag = scanned.getFirst();
        // The scanner stops at the first character a hashtag cannot contain. A value it only partly accepted —
        // "cricket-world" scans as "cricket" — is not the tag the client named, and following the prefix would
        // be a surprise.
        return tag.equals(stripped.toLowerCase(java.util.Locale.ROOT)) ? tag : null;
    }
}
