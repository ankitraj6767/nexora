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
        com.nexora.media.api.MediaView cover,
        /**
         * Whether this profile may be indexed by search engines — the web client's {@code robots} meta tag.
         *
         * <p>True only when all four hold: the profile is visible to a signed-out reader
         * ({@code privacy.profile.visibility = EVERYONE}), its owner opted in ({@code privacy.search_engine_indexing},
         * off by default), the account is {@code ACTIVE}, and it is not a minor's — a minor's profile is never
         * indexable whatever the setting says. The same for every viewer: it is a fact about the viewed profile,
         * and each input is either already visible to anybody who can see the profile or a yes/no its owner chose
         * to publish.
         */
        boolean indexable,
        /**
         * Whether the viewer may schedule posts — i.e. holds {@code posts:schedule:write:own} (the CREATOR and
         * BUSINESS roles). Self-reads only: null, and therefore absent from the JSON, on anybody else's profile,
         * because which role an account holds is not something another person's client needs or should learn.
         *
         * <p>Read from the principal that made this request rather than from the role table, so it is exactly the
         * answer {@code POST /posts} with {@code scheduledFor} would get. A client uses it to show or hide the
         * scheduler; the server still refuses without the permission. Additive.
         */
        Boolean canSchedulePosts,
        /**
         * The profile's links, in the owner's order, at most five (V1074). Never null; empty when there are none.
         * Visible to anybody who can see the profile, like {@code websiteUrl} — which is the first link's URL, kept
         * for clients that predate the list. Every link is user-supplied: render with {@code nofollow ugc}.
         */
        java.util.List<Link> links,
        /**
         * The birthday, or null (absent) when it is not set or this viewer may not see it — the two are
         * indistinguishable, as for every gated field. Always present on a self-read. For anybody else it needs
         * {@code privacy.profile.birthday_visibility} (default {@code NO_ONE}) to admit them, and is never shown for
         * a minor's account whatever that setting holds. {@code year} is present only on a self-read or when the
         * owner turned {@code showBirthYear} on.
         */
        Birthday birthday,
        /**
         * The owner's {@code showBirthYear} choice, for the edit form. Self-reads only; null (absent) for anybody
         * else, since it would say whether the year is being withheld.
         */
        Boolean showBirthYear
) {

    /** @param label optional; null when the owner gave none */
    public record Link(String url, String label) {
    }

    /**
     * @param month 1–12
     * @param day   1–31
     * @param year  null unless the viewer may see it
     */
    public record Birthday(int month, int day, Integer year) {
    }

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
