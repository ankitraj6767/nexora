package com.nexora.communities.api;

import java.time.Instant;
import java.util.UUID;

/**
 * A community as one particular viewer may see it.
 *
 * <p>Every field here has already passed that viewer's checks, and some are deliberately null <em>because</em>
 * they were withheld. A client renders this without making any further authorization decision — that is the
 * contract, and it is what keeps the decision in the backend ({@code adr/0007}).
 *
 * <h2>{@code viewerRole} and {@code viewerRequestPending} are why one type serves every surface</h2>
 * Discovery, the community's own page and "my communities" all return this. The alternative — a lean
 * discovery view and a rich member view — means the client has to know which one it is holding, and the
 * bug that follows is a join button rendered for somebody who is already a member.
 *
 * @param description         always populated when set, and that is safe rather than lax: a
 *                           {@link CommunityVisibility#PRIVATE} community never reaches a non-member at all
 *                           (the gate answers {@code 404} first), and the other two publish their description
 *                           on purpose so somebody can decide whether to join. There is deliberately no
 *                           field-level gate here to forget to apply
 * @param memberCount        the maintained counter, not a {@code COUNT(*)}. Shown because a community's size
 *                           is one of the two things people use to decide whether to join
 * @param postCount          maintained counter. Zero for every community today: posting into a community is
 *                           not wired yet (see {@link CommunityAccess}), and this field reporting a number
 *                           nothing increments would be worse than reporting the truth
 * @param viewerRole         the caller's container-scoped role, or null when they are not a member or are
 *                           signed out
 * @param viewerRequestPending whether the caller has an undecided join request. Distinct from
 *                           {@code viewerRole == null}: one means "ask to join", the other means "waiting"
 * @param viewerBanned       whether the caller is banned. Surfaced rather than hidden, because a person who
 *                           cannot rejoin is entitled to know that instead of watching a button fail
 * @param canRead            whether the caller may read this community's contents at all
 * @param quarantined        set by staff enforcement. Members can still read a quarantined community; it is
 *                           removed from discovery and recommendation
 */
public record CommunityView(
        UUID id,
        String slug,
        String name,
        String description,
        CommunityVisibility visibility,
        String category,
        UUID avatarMediaId,
        UUID coverMediaId,
        UUID ownerId,
        long memberCount,
        long postCount,
        boolean approvalRequired,
        boolean postApprovalRequired,
        boolean memberInviteEnabled,
        CommunityRole viewerRole,
        boolean viewerRequestPending,
        boolean viewerBanned,
        boolean canRead,
        boolean quarantined,
        Instant createdAt,
        QuarantineNotice quarantineNotice
) {
    /** Only an active, nonbanned member sees the current public reason and expiry; no case or actor identity. */
    public record QuarantineNotice(CommunityQuarantine.PublicReasonCode reasonCode, Instant expiresAt) {}

    /** Whether the caller is an active member of any kind. */
    public boolean viewerIsMember() {
        return viewerRole != null;
    }

    /** Never prints the description: it is user-supplied text and this can reach a log line. */
    @Override
    public String toString() {
        return "CommunityView[id=%s, slug=%s, visibility=%s, viewerRole=%s]"
                .formatted(id, slug, visibility, viewerRole);
    }
}
