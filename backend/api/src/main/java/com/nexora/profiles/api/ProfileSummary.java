package com.nexora.profiles.api;

import java.util.UUID;

/**
 * The minimum needed to render an account as a row: a face, a name, a link.
 *
 * <h2>Why this exists</h2>
 * Most payloads in this product carry user ids and nothing else, and that is deliberate rather than
 * lazy. {@code socialgraph} returns ids so it does not have to depend on {@code profiles} — the module
 * dependency runs the other way — and {@code notifications} stores an {@code actorId} because a
 * denormalised display name would be a second, staler copy of something the profile already owns.
 *
 * <p>The consequence is that a caller holding a friends list, a block list, a page of friend requests
 * or a notification tray has ids it cannot render. Until this type existed there was no endpoint
 * anywhere that resolved a user id to a name — {@code ProfileController} exposed only {@code /{handle}}
 * and {@code /me}, and {@code ProfileDirectory} is an internal port for the search index. That is
 * precisely why the notification tray rendered every actor as the literal word "Someone".
 *
 * <h2>Why it is not {@link ProfileView}</h2>
 * {@code ProfileView} is a full profile assembled for one viewer, including field-level gating, three
 * graph counts and a relationship label. Returning a hundred of those to draw a hundred avatars would
 * ship a large multiple of the data actually needed, and every extra field is another field to get the
 * gating right on.
 *
 * <p>So this carries four things and stops. There is no bio, no location, no counts and no
 * relationship: none of them are needed to draw a row, and a bio in particular is field-gated on the
 * profile, which would mean re-deciding that gate here.
 *
 * <h2>Gating</h2>
 * A summary is only ever produced for an account the viewer may see. Ids that fail the profile gate are
 * <b>omitted from the response</b> rather than returned as a tombstone — a placeholder row would confirm
 * that the id names a real account, which for a blocked or private account is the disclosure the gate
 * exists to prevent. Callers must therefore treat a missing id as "not available to you", which is the
 * same rule every other read path in the product follows.
 *
 * @param userId          the account
 * @param handle          current handle. Mutable, so it is for display and links, never a key
 * @param displayName     as typed, Unicode. May be null for an account that never set one
 * @param avatarMediaId   the avatar asset, or null. Not a URL: turning a media id into a signed
 *                        rendition URL is {@code media}'s job, and inlining one here would bake this
 *                        response's cache lifetime to the shortest URL expiry in it
 * @param verified        the real verification flag, so a client does not have to guess from the handle
 */
public record ProfileSummary(
        UUID userId,
        String handle,
        String displayName,
        UUID avatarMediaId,
        boolean verified
) {
}
