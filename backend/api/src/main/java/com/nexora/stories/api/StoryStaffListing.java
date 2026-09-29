package com.nexora.stories.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Stories newest first, for the staff content browser ({@code GET /api/v1/moderation/content/STORY}) only —
 * expired, archived and deleted ones included, which by the time anybody looks is most of them.
 *
 * <p>Metadata only — never the text or the media id; a reviewer opens a story through the justified, audited
 * {@link StoryCaseSnapshots} lookup. Moderation gates the call; do not call it from elsewhere.
 */
public interface StoryStaffListing {

    /**
     * Derived states, in precedence order: {@code DELETED} ({@code deleted_at} set), {@code ARCHIVED}
     * ({@code archived_at} set), {@code EXPIRED} (past {@code expires_at}), otherwise {@code ACTIVE}.
     */
    List<String> STATES = List.of("ACTIVE", "EXPIRED", "ARCHIVED", "DELETED");

    /** One keyset page, ordered {@code (created_at DESC, id DESC)}. */
    List<Row> staffPage(Query query);

    /** The same shape as {@code posts.api.PostStaffListing.Query}. */
    record Query(String state, UUID authorId, Instant since, Instant until, Instant beforeAt, UUID beforeId,
                 int fetch) {
    }

    record Row(UUID storyId, UUID authorId, String kind, String audience, String state, Instant createdAt,
               Instant expiresAt) {
    }
}
