package com.nexora.posts.api;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * A reported post, for the moderation case-content read ({@code GET /api/v1/moderation/cases/{caseId}/content}).
 *
 * <p>Deliberately not gated by the privacy evaluator: a reviewer must see content the reporter could see and they
 * cannot — a friends-only post, a removed one. The gate is upstream, in moderation: only the item linked to the
 * case, only to staff holding the case-scoped read permission, and every read audited. Do not call this from any
 * other surface.
 */
public interface PostCaseSnapshots {

    Optional<Snapshot> postSnapshot(UUID postId);

    /**
     * @param state         the stored state (PUBLISHED, REMOVED, …); {@code deletedAt} set when the author deleted it
     * @param mediaAssetIds attached assets, in order. Rendering them needs {@code media:asset:read:case}
     */
    record Snapshot(UUID postId, UUID authorId, String kind, String body, String audience, String state,
                    Instant createdAt, Instant editedAt, Instant deletedAt, UUID originalPostId,
                    List<UUID> mediaAssetIds) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "PostCaseSnapshot[%s]".formatted(postId);
        }
    }
}
