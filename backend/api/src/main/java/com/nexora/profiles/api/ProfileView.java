package com.nexora.profiles.api;

import java.time.Instant;
import java.util.UUID;

/**
 * A profile as one particular viewer is allowed to see it.
 *
 * <h2>Fields are nullable because they were <em>withheld</em>, not because they are empty</h2>
 * A null {@code locationText} means either "not filled in" or "you are not permitted to see it", and the
 * response deliberately does not distinguish them. Adding a {@code locationHidden: true} flag would be
 * friendlier and would also tell a stranger that this person has recorded a location and chosen to hide
 * it — which is information the setting exists to withhold.
 *
 * <p>The same reasoning governs the counts. They are null when the corresponding list is not visible,
 * rather than zero: a zero would be a lie, and a lie a client might render as "0 friends".
 *
 * @param relationshipLabel what to show on the follow button — {@code SELF}, {@code FRIENDS},
 *                          {@code FOLLOWING}, {@code FOLLOWS_YOU}, {@code MUTUAL}, {@code NONE},
 *                          {@code REQUESTED}. Derived from the relationship the privacy gate already
 *                          loaded, so rendering it costs no extra query
 * @param canMessage        whether the message affordance should be shown at all. Computed from the
 *                          target's setting rather than guessed by the client, so a disabled-looking
 *                          button is never shown where sending would in fact fail
 */
public record ProfileView(
        UUID userId,
        String handle,
        String displayName,
        String bio,
        String pronouns,
        String locationText,
        String websiteUrl,
        String workplace,
        String education,
        UUID avatarMediaId,
        String avatarBlurhash,
        UUID coverMediaId,
        boolean verified,
        Instant joinedAt,
        Long followerCount,
        Long followingCount,
        Long friendCount,
        String relationshipLabel,
        boolean canMessage,
        boolean isSelf
) {

    /** How the viewer relates to this account, as a single label for the primary action button. */
    public enum RelationshipLabel {
        SELF, FRIENDS, MUTUAL, FOLLOWING, FOLLOWS_YOU, REQUESTED, NONE
    }
}
