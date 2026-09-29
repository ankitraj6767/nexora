package com.nexora.shortvideo.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Short videos newest first, for the staff content browser ({@code GET /api/v1/moderation/content/SHORT_VIDEO})
 * only, deleted ones included.
 *
 * <p>Metadata only — never the caption or the media ids. A video is a surface over a companion post, and that post is
 * what users report, what cases are opened on and what carries the safety label, so each row names it
 * ({@code postId}); moderation joins its own facts on that id. Ungated like {@link ShortVideoAccess#summary};
 * moderation gates the call. Do not call it from any other surface.
 */
public interface ShortVideoStaffListing {

    /** {@code ACTIVE}, or {@code DELETED} ({@code deleted_at} set). */
    List<String> STATES = List.of("ACTIVE", "DELETED");

    /** One keyset page, ordered {@code (created_at DESC, id DESC)}. */
    List<Row> staffPage(Query query);

    /** The same shape as {@code posts.api.PostStaffListing.Query}. */
    record Query(String state, UUID authorId, Instant since, Instant until, Instant beforeAt, UUID beforeId,
                 int fetch) {
    }

    /** @param postId the companion post, or null while it has not been created */
    record Row(UUID itemId, UUID postId, UUID authorId, String audience, int durationMs, String state,
               Instant createdAt) {
    }
}
