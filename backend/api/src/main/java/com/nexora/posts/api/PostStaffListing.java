package com.nexora.posts.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Posts newest first, for the staff content browser ({@code GET /api/v1/moderation/content/POST}) only.
 *
 * <h2>Metadata, never the body</h2>
 * A list row is ids, kind, audience, state and time. The body and the media ids do not cross this port: a reviewer
 * who wants to read a post opens it through the case-scoped content lookup ({@link PostCaseSnapshots}), which
 * requires a justification and is audited with the fields shown. A browser that carried bodies would be a
 * justification-free bulk read of everything anybody has written.
 *
 * <h2>Ungated, like {@link PostCaseSnapshots}</h2>
 * Every audience and every state, deleted included, because a reviewer must be able to find what the audience rule
 * hides. Moderation gates the call (route permission, justification header, audited list read). Do not call this
 * from any other surface.
 */
public interface PostStaffListing {

    /** The states a filter may name: the stored lifecycle states, plus {@code DELETED} ({@code deleted_at} set). */
    List<String> STATES = List.of("PUBLISHED", "PENDING_APPROVAL", "SCHEDULED", "DRAFT", "AWAITING_MEDIA",
            "DELETED");

    /**
     * One keyset page, ordered {@code (created_at DESC, id DESC)}.
     *
     * @return at most {@code query.fetch()} rows strictly after the {@code (beforeAt, beforeId)} key
     */
    List<Row> staffPage(Query query);

    /**
     * @param state    one of {@link #STATES}, or null for all
     * @param authorId only this author's posts, or null
     * @param since    inclusive lower bound on {@code created_at}, or null
     * @param until    exclusive upper bound on {@code created_at}, or null
     * @param beforeAt the previous page's last {@code created_at} (with {@code beforeId}), or null for the first page
     */
    record Query(String state, UUID authorId, Instant since, Instant until, Instant beforeAt, UUID beforeId,
                 int fetch) {
    }

    /**
     * @param state        the stored state, or {@code DELETED} when the author deleted it
     * @param authorPageId the page it was published as, when it is a page post
     * @param communityId  the community it was posted in, when there is one
     */
    record Row(UUID postId, UUID authorId, UUID authorPageId, UUID communityId, String kind, String audience,
               String state, Instant createdAt) {
    }
}
