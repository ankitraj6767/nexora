package com.nexora.communities.api;

import java.time.Instant;
import java.util.UUID;

/**
 * An invitation to join a community, as the invitee sees it.
 *
 * <p>Carries enough about the community to decide without accepting first — its name, slug and size. That
 * matters for a {@link CommunityVisibility#PRIVATE} community, which the invitee cannot look up: without
 * these fields an invitation would be a decision made blind, and the safe answer to a blind decision is
 * always to decline.
 *
 * <p>The inviter is named. An invitation from somebody you know is a different proposition from one from a
 * stranger, and a person needs that to judge it. The block gate is applied before creation and again at read time;
 * an unavailable inviter or community is omitted rather than exposing a bare identifier.
 */
public record CommunityInviteView(
        UUID id,
        UUID communityId,
        String communitySlug,
        String communityName,
        CommunityVisibility communityVisibility,
        long communityMemberCount,
        UUID inviterId,
        String inviterHandle,
        String state,
        Instant createdAt
) {
}
