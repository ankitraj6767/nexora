package com.nexora.communities.api;

import java.time.Instant;
import java.util.UUID;

/**
 * An announcement from a community's moderators.
 *
 * <p>Announcements are the community's own voice: read-only to members, writable only by moderators. They
 * exist separately from posts rather than as a pinned post because the two have different lifecycles — an
 * announcement is pinned until a date and is not part of anybody's feed, while a post is fanned out and
 * scored. Modelling one as the other means either announcements that scroll away or posts that cannot be
 * ranked.
 *
 * @param postId  optional link to a fuller post. Null today for every announcement, because posting into a
 *                community is not wired yet — the column exists in {@code V1009} for that integration
 * @param pinnedUntil after which clients stop giving it prominence. Null means it stays until removed
 */
public record CommunityAnnouncementView(
        UUID id,
        UUID communityId,
        UUID postId,
        String body,
        UUID createdBy,
        String createdByHandle,
        Instant pinnedUntil,
        Instant createdAt
) {

    /** Never prints the body: it is user-supplied text. */
    @Override
    public String toString() {
        return "CommunityAnnouncementView[id=%s, communityId=%s]".formatted(id, communityId);
    }
}
