package com.nexora.feed.infrastructure;

import java.time.Instant;
import java.util.UUID;

/** Scalar membership row for one bounded HOME browsing snapshot; not a rendered post. */
public record RankedHomeSnapshotRow(UUID postId, UUID authorId, Instant createdAt) {
}
