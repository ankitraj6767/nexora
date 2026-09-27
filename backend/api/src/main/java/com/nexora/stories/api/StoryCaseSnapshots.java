package com.nexora.stories.api;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * A reported story, for the moderation case-content read — including one that has expired or been archived, which
 * is the common case by the time a reviewer opens it. Moderation gates the call; do not call it from elsewhere.
 */
public interface StoryCaseSnapshots {

    Optional<Snapshot> storySnapshot(UUID storyId);

    record Snapshot(UUID storyId, UUID authorId, String kind, String textBody, UUID mediaAssetId, String audience,
                    Instant createdAt, Instant expiresAt, Instant archivedAt, Instant deletedAt) {
        /** Never prints the text. */
        @Override
        public String toString() {
            return "StoryCaseSnapshot[%s]".formatted(storyId);
        }
    }
}
