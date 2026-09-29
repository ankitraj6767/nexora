package com.nexora.pages.api;

import java.time.Instant;
import java.util.UUID;

/**
 * A page as one particular viewer may see it.
 *
 * @param viewerRole      the caller's role on this page, or null. Drives every management affordance
 * @param viewerFollows   the caller's own fact, so it is disclosed to them and nobody else
 * @param contactAddress  a free-text address (V1064), withheld exactly like the email and phone
 * @param ctaType         one of {@code PageEntity.CallToAction}; {@code CALL}/{@code EMAIL} carry no {@code ctaUrl}
 *                        and use the contact phone / email, every other type carries an {@code https} {@code ctaUrl}
 * @param contactEmail    null when the page has none <b>or</b> when the viewer is not a role holder. A page's
 *                        contact address is published deliberately, so it is shown when set — but a
 *                        {@code DRAFT} page's is not, because nothing about a draft is published yet
 * @param verified        the real badge, so a client never has to infer it from the name
 * @param canPublish      whether the caller may post as this page. Computed from the role and the state
 *                        together, because an {@code EDITOR} on an {@code UNPUBLISHED} page cannot
 */
public record PageView(
        UUID id,
        String slug,
        String name,
        String category,
        String description,
        UUID ownerUserId,
        UUID avatarMediaId,
        UUID coverMediaId,
        String contactEmail,
        String contactPhone,
        String contactAddress,
        String websiteUrl,
        String ctaType,
        String ctaUrl,
        PageState state,
        boolean verified,
        int followerCount,
        PageRole viewerRole,
        boolean viewerFollows,
        boolean canPublish,
        Instant createdAt
) {

    /** Never prints the description or the contact details. */
    @Override
    public String toString() {
        return "PageView[id=%s, slug=%s, state=%s, verified=%s, followers=%d]"
                .formatted(id, slug, state, verified, followerCount);
    }
}
