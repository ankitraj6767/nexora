package com.nexora.comments.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Comments newest first, for the staff content browser ({@code GET /api/v1/moderation/content/COMMENT}) only.
 *
 * <p>Metadata only — never the body, which a reviewer reads through the justified, audited
 * {@link CommentCaseSnapshots} lookup. Ungated for the same reason that port is; moderation gates the call. Do not
 * call it from any other surface.
 */
public interface CommentStaffListing {

    /** The stored states, plus {@code DELETED} ({@code deleted_at} set). */
    List<String> STATES = List.of("PUBLISHED", "HELD", "HIDDEN", "DELETED");

    /** One keyset page, ordered {@code (created_at DESC, id DESC)}. */
    List<Row> staffPage(Query query);

    /** The same shape as {@code posts.api.PostStaffListing.Query}. */
    record Query(String state, UUID authorId, Instant since, Instant until, Instant beforeAt, UUID beforeId,
                 int fetch) {
    }

    /** @param parentCommentId the comment this replies to, or null for a top-level comment */
    record Row(UUID commentId, UUID postId, UUID authorId, UUID parentCommentId, String state, Instant createdAt) {
    }
}
