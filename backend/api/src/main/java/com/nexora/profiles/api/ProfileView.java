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
 *                          {@code REQUESTED}
 * @param outgoingFriendRequestId the pending request <em>this viewer sent</em>, or null. Set exactly when
 *                          {@code relationshipLabel} is {@code REQUESTED}, and it is what the cancel route
 *                          takes. Without it a client knows a request is outstanding and cannot withdraw it
 *                          except by searching its own outgoing list for this account
 * @param incomingFriendRequestId the pending request <em>the target sent</em>, or null. What accept and
 *                          decline take. Note the label does not cover this case — an incoming request leaves
 *                          the label at whatever the settled edges say, usually {@code NONE}, because the
 *                          primary button there is "Accept", not a state of the viewer's own doing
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
        UUID outgoingFriendRequestId,
        UUID incomingFriendRequestId,
        boolean canMessage,
        boolean isSelf,
        /**
         * The avatar and cover as renderable media — signed rendition URLs, empty until processed — or null
         * when none is set. Additive beside the ids, which older clients read. The profile gate has already
         * admitted this viewer by the time either is rendered, so they carry no gate of their own.
         */
        com.nexora.media.api.MediaView avatar,
        com.nexora.media.api.MediaView cover
) {

    /**
     * How the viewer relates to this account, as a single label for the primary action button.
     *
     * <h2>{@code REQUESTED} was unreachable for several releases</h2>
     * The value was declared here and the derivation had no branch producing it: it checked friends, mutual
     * follow, follows-out, follows-in, then fell through to {@code NONE}. So a profile the viewer had already
     * friend-requested reported {@code NONE}, and a client rendering the primary button from the label alone
     * showed "Add friend" — which then failed as a duplicate against a request the client had no way to see.
     *
     * <p>Worth recording because the fix was necessarily two-part. Adding the branch makes the label honest but
     * still leaves a client unable to <em>act</em>: cancelling needs the row's id, and that is why
     * {@code outgoingFriendRequestId} exists alongside it rather than as a later improvement.
     */
    public enum RelationshipLabel {
        SELF, FRIENDS, MUTUAL, FOLLOWING, FOLLOWS_YOU, REQUESTED, NONE
    }
}
