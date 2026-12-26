package com.nexora.communities.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Communities (groups) newest first, for the staff content browser
 * ({@code GET /api/v1/moderation/content/COMMUNITY}) only — private, quarantined and deleted ones included.
 *
 * <p>Metadata only: the slug and visibility, not the name or description, which a reviewer reads through the
 * justified, audited content lookup. Moderation gates the call; do not call it from any other surface.
 */
public interface CommunityStaffListing {

    /**
     * Derived states, in precedence order: {@code DELETED} ({@code deleted_at} set), {@code QUARANTINED}
     * (legacy indefinite or not yet expired), otherwise {@code ACTIVE}.
     */
    List<String> STATES = List.of("ACTIVE", "QUARANTINED", "DELETED");

    /** One keyset page, ordered {@code (created_at DESC, id DESC)}. {@code authorId} filters on the owner. */
    List<Row> staffPage(Query query);

    /** The same shape as {@code posts.api.PostStaffListing.Query}; {@code authorId} is the owner. */
    record Query(String state, UUID authorId, Instant since, Instant until, Instant beforeAt, UUID beforeId,
                 int fetch) {
    }

    /** @param visibility a {@link CommunityVisibility} name */
    record Row(UUID communityId, String slug, UUID ownerId, String visibility, String state, long memberCount,
               Instant createdAt) {
    }
}
