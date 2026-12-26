package com.nexora.communities.api;

import java.time.Instant;
import java.util.UUID;

/**
 * Internal, transactional owner-module port for the staged moderation workflow.
 *
 * <p>No route calls this port yet. Its caller must enforce the current staff permission, distinct approvals,
 * case and decision provenance, exact duration and transactional audit before using it. Nothing here grants
 * staff authority on its own.
 */
public interface CommunityQuarantine {
    /**
     * Applies one exact approved decision to a live community still owned by the case's subject.
     * Same association is idempotent; an active different or legacy quarantine must not be overwritten.
     */
    boolean apply(UUID communityId, UUID expectedOwnerId, UUID caseId, UUID decisionId,
                  Instant appliedAt, Instant expiresAt);

    /** Reverses only the exact case and decision still holding the quarantine; never restores a deleted row. */
    boolean reverse(UUID communityId, UUID caseId, UUID decisionId, Instant now);
}
