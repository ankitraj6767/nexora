package com.nexora.pages.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Pages newest first, for the staff content browser ({@code GET /api/v1/moderation/content/PAGE}) only — drafts,
 * unpublished and deleted pages included, which {@link PageAccess#summary} deliberately does not resolve.
 *
 * <p>Metadata only: the slug (the page's public address, the equivalent of an account handle) but not the name,
 * description or contact points, which a reviewer reads through the justified, audited content lookup. Moderation
 * gates the call; do not call it from any other surface.
 */
public interface PageStaffListing {

    /** {@link PageState} names, plus {@code DELETED} ({@code deleted_at} set). */
    List<String> STATES = List.of("PUBLISHED", "DRAFT", "UNPUBLISHED", "DELETED");

    /** One keyset page, ordered {@code (created_at DESC, id DESC)}. {@code authorId} filters on the owner. */
    List<Row> staffPage(Query query);

    /** The same shape as {@code posts.api.PostStaffListing.Query}; {@code authorId} is the owner. */
    record Query(String state, UUID authorId, Instant since, Instant until, Instant beforeAt, UUID beforeId,
                 int fetch) {
    }

    record Row(UUID pageId, String slug, UUID ownerUserId, String state, boolean verified, Instant createdAt) {
    }
}
