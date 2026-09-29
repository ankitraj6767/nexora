package com.nexora.posts.api;

import java.util.Locale;
import java.util.Optional;

/**
 * Why a community moderator removed a published post from the community (V1078).
 *
 * <p>A closed set rather than free text because the <b>author is shown it</b> ("Removed by community moderators:
 * off-topic"), and text a moderator types for the author is a different document from a note to co-moderators. The
 * note, when there is one, goes to the community's moderation log only. Mirrors
 * {@code posts_post_community_removal_reason_valid}; adding a value needs the migration too.
 *
 * <p>Deliberately community-scale reasons. A post that breaks the platform's rules — rather than this community's —
 * is for a report, which a community moderator can file like anybody else; this removal takes the post out of one
 * community and has no effect on the author's standing.
 */
public enum CommunityRemovalReason {

    /** Breaks one of the community's own rules. */
    BREAKS_RULES,

    /** Not what this community is about. */
    OFF_TOPIC,

    /** Repetitive, promotional or unsolicited. */
    SPAM,

    /** Targets or demeans a member. */
    HARASSMENT,

    /** Anything else; the moderator's note (log only) says what. */
    OTHER;

    public static Optional<CommunityRemovalReason> parse(String value) {
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(valueOf(value.trim().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }
}
