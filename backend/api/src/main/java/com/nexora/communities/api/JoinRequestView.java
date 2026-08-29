package com.nexora.communities.api;

import java.time.Instant;
import java.util.UUID;

/**
 * A pending or decided request to join a community.
 *
 * <p>Two audiences read this and they are given different amounts of it, which is why {@code message} is
 * nullable rather than always populated:
 *
 * <ul>
 *   <li>A <b>moderator</b> reading the queue sees the applicant and their message. That is the point of the
 *       queue — deciding without seeing what somebody wrote about themselves is deciding on a handle.</li>
 *   <li>The <b>applicant</b> reading their own request sees their own message back.</li>
 * </ul>
 *
 * Nobody else can read one at all. In particular a member cannot enumerate who has asked to join, because
 * "who tried to get into this support group and was refused" is a list that must not exist as an endpoint.
 *
 * @param decidedBy the moderator who decided, or null while pending. Populated because a community's
 *                  moderation log is visible to its moderators, and an approval nobody can attribute is how
 *                  co-moderators end up accusing each other
 */
public record JoinRequestView(
        UUID id,
        UUID communityId,
        UUID userId,
        String handle,
        String displayName,
        String message,
        String state,
        UUID decidedBy,
        Instant createdAt,
        Instant decidedAt
) {

    /** Never prints the message: it is user-supplied text. */
    @Override
    public String toString() {
        return "JoinRequestView[id=%s, communityId=%s, userId=%s, state=%s]"
                .formatted(id, communityId, userId, state);
    }
}
