package com.nexora.pages.infrastructure;

import java.time.Instant;
import java.util.UUID;

/** Immutable keyset facts for the caller's own page membership, never a managed role/follower entity. */
public interface OwnPageEdge {
    UUID getPageId();
    Instant getCreatedAt();
}
