package com.nexora.communities.api;

import java.time.Instant;
import java.util.UUID;

/**
 * One row of a community's roster.
 *
 * <p>Handle and display name only. A roster is a list of people in a shared space, and it must not become a
 * bulk profile-disclosure surface: nothing here reports a bio, a location, a workplace, an email or a
 * follower count, all of which are individually privacy-gated on the profile and none of which the roster
 * needs. Hydrating the full profile and then trimming it would put a filter where an absence belongs.
 *
 * @param joinedAt real context — "a member since 2024" is how somebody judges whether a reply is from a
 *                 regular or from an account that arrived this morning
 */
public record CommunityMemberView(
        UUID userId,
        String handle,
        String displayName,
        CommunityRole role,
        Instant joinedAt
) {
}
